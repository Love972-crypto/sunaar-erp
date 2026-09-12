/* Synthetic browser regression: every API request is intercepted, so no live
   customer data, authentication or call record is read or changed. Run with an
   existing Playwright installation and a running local Vite server. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const base = process.env.CUSTOMER_BROWSER_URL || 'http://127.0.0.1:5173';
const output = process.env.CUSTOMER_BROWSER_OUTPUT || path.join(os.tmpdir(), 'sunaar-customer-workspace-check');
const user = { id: 999991, role: 'super_admin', account_type: 'admin', name: 'Browser Preview', branch_ids: [25] };
const customer = { unique_customer_id: '25/preview', customer_id: 'preview', customer_name: 'Preview Customer With A Long Name', branch_id: 25, branch_code: 'PREVIEW', branch_name: 'Preview Showroom', rso_name: 'Preview RSO', mobile: '9000000001', created_date: '2024-05-01', first_purchase: '2024-05-12', last_purchase: '2026-09-10', period_bills: 2, period_gross: 240000, period_return: 15000, period_net: 225000, active_kitty_accounts: 2, new_kitty_accounts: 1, registration_segment: 'existing_registration', buyer_segment: 'existing_buyer' };
const bill = { unique_bill_id: '2026/25/PREVIEW', invoice_no: 'PREVIEW', bill_first_date: '2026-09-10', branch_code: 'PREVIEW', rso_name: 'Preview RSO', gross_amt: 240000, return_amt: 15000, net_amt: 225000, is_partial_return: true, sale_has_return: true, cash: 40000, upi: 200000 };
const account = { source_record_key: 'preview-account', scheme_account_no: 'P001', scheme_group_id: 'GROUP01', scheme_type: 'Preview Savings Scheme', scheme_amount: 100000, branch_code: 'PREVIEW', installment_amount: 10000, total_installments: 10, paid_installments: 6, pending_installments: 1, enrollment_date: '2026-03-01', maturity_date: '2026-12-01', maturity_amount: 110000, last_payment_date: '2026-08-10', draw_date: '2026-09-15', draw_no: 7, draw_status: 'pending', group_status: 'Active', maturity_type: 'OPEN', is_actionable: true, seen_now: true, rso_name: 'Preview RSO' };
const profile = { identity: { ...customer, email: 'preview@example.invalid', address: 'Synthetic browser fixture', kitty: true }, lifetime: { total_bills: 2, bills_with_return: 1, bills_fully_returned: 0, lifetime_gross: 240000, lifetime_return: 15000, lifetime_net: 225000, first_purchase: customer.first_purchase, last_purchase: customer.last_purchase }, bills: [bill], category_mix: [{ cat: 'diamond-jewellery', gross_value: 240000, return_value: 15000, pieces: 2 }], occasions: { birthday: '1990-09-21', anniversary: '2015-11-10' }, kitty: { accounts: [account], summary: { total_accounts: 1, active_accounts: 1, pending_installments: 1, estimated_due_amount: 10000 }, coverage: { state: 'covered', last_synced_at: '2026-09-11T05:00:00Z', active_since: '2022-03-01' } }, activity: [{ id: 'scheme:preview', label: 'Kitty call', occurred_at: '2026-09-10T10:00:00Z', status: 'payment_promised', remark: 'Synthetic callback note. Customer will visit after work.', follow_up_date: '2026-09-12', actor_name: 'Preview RSO' }], related_records: { orders: [] }, source_quality: { warnings: [{ code: 'receipts', message: 'Receipt-level collection is awaiting verified customer links.' }] } };
const report = { period: { from: '2026-04-01', to: '2026-09-11' }, summary: { gross_sales: 240000, return_value: 15000, net_sales: 225000, bill_count: 2, buyer_count: 1, kitty_new_accounts: 1, kitty_active_accounts: 1, kitty_customers: 1 }, registration_segments: [{ key: 'existing_registration', label: 'Existing registration', customers: 1, bills: 2, gross: 240000, returns: 15000, net: 225000 }], buyer_segments: [{ key: 'existing_buyer', label: 'Existing buyer', customers: 1, bills: 2, gross: 240000, returns: 15000, net: 225000 }], customers: [customer], pagination: { page: 1, pages: 1, total: 1, perPage: 15 }, branches: [{ id: 25, code: 'PREVIEW', name: 'Preview Showroom', active_since: '2022-03-01', coverage: true, coverage_state: 'covered' }, { id: 26, code: 'FUTURE', name: 'Registered Showroom', active_since: null, coverage: false, coverage_state: 'not_trading' }], coverage: { complete: true, missingShowrooms: [] }, rso_options: [{ value: '100', label: 'Preview RSO' }], definitions: { history_from: '2022-03-31', history_limitation: 'First purchase means first observed purchase in available history.' } };
const contribution = { customers: 1, buyers: 1, bills: 2, gross: 240000, returns: 15000, net: 225000, new_kitty_accounts: 1, active_kitty_accounts: 1, new_registrations: 0, existing_registrations: 1, unknown_registrations: 0, first_time_buyers: 0, existing_buyers: 1, unknown_purchase: 0, financial_coverage_complete: true, kitty_coverage_complete: true };
report.showroom_contribution = [
    { ...contribution, branch_id: 25, branch_code: 'PREVIEW', branch_name: 'Preview Showroom', active_since: '2022-03-01', coverage_state: 'covered' },
    { ...Object.fromEntries(Object.keys(contribution).map((key) => [key, null])), branch_id: 26, branch_code: 'FUTURE', branch_name: 'Registered Showroom', active_since: null, coverage_state: 'not_trading' },
];
report.rso_contribution = Array.from({ length: 18 }, (_, index) => ({ ...contribution, rso_emp_code: String(100 + index), rso_name: `Preview RSO ${index + 1}` }));
report.monthly_trend = [
    { ...contribution, month: '2026-04', from: '2026-04-01', to: '2026-04-30', kitty_enrollment_basis: 'retained_snapshot' },
    { month: '2026-05', from: '2026-05-01', to: '2026-05-31', buyers: null, bills: null, gross: null, returns: null, net: null, new_kitty_accounts: null, financial_coverage_complete: false, kitty_enrollment_basis: 'retained_snapshot' },
];
const exportedCsv = '\uFEFFCustomer ID,Customer Name,Net Sales,Financial Coverage\npreview,"Preview Customer, One",225000.25,true\nexport-only,"\'@Preview Two",No data,false\n';
const callOpportunities = { mode: 'suggestions', as_of: '2026-09-11', items: [
    { key: 'preview-collection', reason: 'kitty_collection', label: 'Kitty installment follow-up', due_date: '2026-09-10', event_date: '2026-09-10', state: 'overdue', source: { kind: 'scheme_call', key: 'private-task-key', task_id: 42 }, source_label: 'Kitty account P001 · GROUP01', context: { summary: 'One scheduled installment is pending in the current source. The call is still open.' }, action: { kind: 'scheme_call', label: 'Open scheme call', href: '/crm/scheme-calling?taskId=42' } },
    { key: 'preview-occasion', reason: 'occasion', label: 'Birthday call', due_date: '2026-09-11', event_date: '2026-09-11', window_end: '2026-09-11', state: 'due', source: { kind: 'celebration', key: 'private-occasion-key' }, source_label: 'Birthday · 11 September', context: { summary: 'The current occasion date supports a birthday call.' }, action: { kind: 'celebration', label: 'Open occasion call', href: '/crm/celebrations?branchId=25&custId=preview&from=2026-09-11&to=2026-09-11' } },
    { key: 'preview-draw', reason: 'draw_reminder', label: 'Upcoming Kitty draw', due_date: '2026-09-11', event_date: '2026-09-14', window_end: '2026-09-14', state: 'due', source: { kind: 'kitty_account', key: 'private-account-key' }, source_label: 'Kitty account P001 · Draw 7', context: { summary: 'Draw 7 is scheduled for 14 September. Venue and results are not provided by this source.' } },
    { key: 'preview-thanks', reason: 'purchase_thank_you', label: 'Purchase thank-you', due_date: '2026-09-11', event_date: '2026-09-10', window_end: '2026-09-13', state: 'due', source: { kind: 'bill', key: 'private-bill-key' }, source_label: 'Bill PREVIEW · 10 September', context: { summary: 'A qualifying purchase falls within the configured thank-you rollout and calling window.' } },
], omissions: [{ reason: 'new_kitty_thank_you', code: 'rollout_not_configured', source_key: 'OMITTED-PRIVATE-SOURCE-KEY' }], source_warnings: [] };
profile.call_opportunities = callOpportunities;
profile.occasions.birthday = '1990-09-11';
account.draw_date = '2026-09-14';

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
    const context = await browser.newContext({ viewport: { width: 360, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript((cachedUser) => {
        localStorage.setItem('sunaar.token', 'synthetic-browser-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(cachedUser));
    }, user);
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const errors = [];
    const failedRequests = [];
    const evidence = [];
    const interactions = [];
    const hitTargets = [];
    const launcherLayouts = [];
    const requests = [];
    const releaseLoading = [];
    const releaseExport = [];
    const exportRequests = [];
    let downloadCount = 0;
    let mode = 'normal';
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('requestfailed', (request) => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
    page.on('download', () => { downloadCount += 1; });
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) return route.continue();
        assert.equal(route.request().method(), 'GET', 'Browser fixture must never submit an API mutation');
        requests.push({ path: url.pathname, q: url.searchParams.get('q') || '' });
        let data = { rows: [], items: [], data: [], total: 0, count: 0, counts: {} };
        if (url.pathname === '/api/auth/me') data = { user };
        if (url.pathname === '/api/crm/customer-mis/export') {
            exportRequests.push(Object.fromEntries(url.searchParams));
            if (mode === 'export-loading') await new Promise((resolve) => releaseExport.push(resolve));
            if (mode === 'export-error') return route.fulfill({ status: 503, json: { message: 'Synthetic export failure' } });
            return route.fulfill({ status: 200, contentType: 'text/csv;charset=utf-8', body: exportedCsv });
        }
        if (url.pathname === '/api/crm/customer-mis') {
            if (mode === 'loading') await new Promise((resolve) => releaseLoading.push(resolve));
            if (url.searchParams.get('q') === 'slow-query') await new Promise((resolve) => setTimeout(resolve, 900));
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic unavailable source' } });
            data = mode === 'empty' || url.searchParams.get('q') === 'no-match'
                ? { ...report, summary: Object.fromEntries(Object.keys(report.summary).map((key) => [key, 0])), customers: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } }
                : report;
            if (mode === 'unknown') data = {
                ...report,
                summary: { ...Object.fromEntries(Object.keys(report.summary).map((key) => [key, null])), financial_coverage_complete: false, financial_customers_with_missing_coverage: 1, kitty_coverage_complete: false, kitty_customers_with_missing_coverage: 1 },
                customers: [{ ...customer, period_bills: null, period_gross: null, period_return: null, period_net: null, active_kitty_accounts: null, new_kitty_accounts: null, financial_coverage: false, kitty_coverage: false, buyer_segment: 'unknown_purchase', first_purchase: null, last_purchase: null }],
                registration_segments: report.registration_segments.map((row) => ({ ...row, bills: null, gross: null, returns: null, net: null })),
                buyer_segments: [{ key: 'unknown_purchase', label: 'Purchase evidence incomplete', customers: 1, bills: null, gross: null, returns: null, net: null }],
                coverage: { complete: false, missingShowrooms: [{ id: 25, code: 'PREVIEW', coverage_state: 'missing' }] },
            };
            if (mode === 'missing-master') data = { ...report, summary: { ...report.summary, missing_customer_masters: 1 }, customers: [{ ...customer, missing_customer_master: true }] };
            data = { ...data, period: { from: url.searchParams.get('from') || report.period.from, to: url.searchParams.get('to') || report.period.to } };
        }
        if (url.pathname.startsWith('/api/crm/customer-overview/')) data = mode === 'unknown'
            ? { ...profile, lifetime: Object.fromEntries(Object.keys(profile.lifetime).map((key) => [key, null])), bills: [], category_mix: [], call_opportunities: { ...callOpportunities, items: callOpportunities.items.filter((item) => item.reason !== 'purchase_thank_you'), omissions: [{ reason: 'shopping_inactivity', code: 'financial_coverage_incomplete' }], source_warnings: [{ code: 'financial_coverage_incomplete', message: 'Purchase evidence is incomplete; inactivity suggestions need coverage since the last purchase.' }] }, source_quality: { financial_amount_basis: 'unknown', warnings: [{ code: 'financial_coverage_incomplete', message: 'Purchase history source coverage is incomplete. Available evidence does not prove zero purchases.' }] } }
            : profile;
        if (url.pathname.startsWith('/api/crm/customer-overview/')) {
            if (mode === 'opportunities-unavailable') data = { ...profile, call_opportunities: undefined };
            if (mode === 'opportunities-unavailable-mode') data = { ...profile, call_opportunities: { mode: 'unavailable', items: callOpportunities.items, omissions: [], source_warnings: [{ code: 'customer_source_unavailable', message: 'The active showroom and customer source could not be verified.' }] } };
            if (mode === 'opportunities-empty') data = { ...profile, call_opportunities: { ...callOpportunities, items: [], omissions: [], source_warnings: [] } };
            if (mode === 'opportunities-omitted') data = { ...profile, call_opportunities: { ...callOpportunities, items: [], source_warnings: [{ code: 'financial_coverage_incomplete', message: 'Purchase evidence is incomplete; inactivity suggestions need coverage since the last purchase.' }] } };
            if (mode === 'opportunities-many') data = { ...profile, call_opportunities: { ...callOpportunities, items: Array.from({ length: 16 }, (_, index) => ({ ...callOpportunities.items[2], key: `draw-${index}`, label: `Kitty draw reminder ${index + 1}`, source_label: `Synthetic account ${index + 1}` })) } };
            if (mode === 'opportunities-unsafe-link') data = { ...profile, call_opportunities: { ...callOpportunities, items: [{ ...callOpportunities.items[0], action: { kind: 'scheme_call', label: 'Untrusted destination', href: 'https://example.invalid/call' } }] } };
            if (mode.startsWith('inactivity-')) {
                const months = Number(mode.split('-')[1]);
                const lastPurchase = months === 3 ? '2026-05-11' : months === 6 ? '2026-01-11' : '2025-08-11';
                data = { ...profile, lifetime: { ...profile.lifetime, last_purchase: lastPurchase }, bills: [{ ...bill, bill_first_date: lastPurchase }], call_opportunities: { ...callOpportunities, items: [{ key: mode, reason: 'shopping_inactivity', label: `Shopping inactivity · ${months} months`, due_date: '2026-09-11', event_date: lastPurchase, state: 'due', source: { kind: 'customer', key: 'private-customer-key' }, source_label: 'Last qualifying purchase', context: { summary: `No qualifying purchase has been observed since ${lastPurchase}. Active Kitty is a separate relationship.`, band: String(months), last_purchase: lastPurchase } }], omissions: [] } };
            }
        }
        if (url.pathname === '/api/crm/scheme-calling/42') return route.fulfill({ status: 404, json: { message: 'Synthetic record unavailable; return navigation remains usable.' } });
        if (url.pathname === '/api/crm/customer-bill-items') data = { rows: [{ tagid: 'PREVIEW-TAG', mastercat: 'Diamond', qty: 1, finalsalepricewithtax: 240000, gw: 12.5, nw: 11.2, dmdwt: 0.5 }], pagination: { page: 1, pages: 1, total: 1, perPage: 15 } };
        await route.fulfill({ status: 200, json: data });
    });
    const geometry = async (name, width) => {
        await page.evaluate(() => document.fonts.ready);
        const result = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, font: getComputedStyle(document.body).fontFamily, mainButtons: [...document.querySelectorAll('.app-page-container .app-button')].filter((el) => el.getClientRects().length).map((el) => ({ text: el.textContent.trim() || el.getAttribute('aria-label'), height: el.getBoundingClientRect().height })) }));
        assert.ok(result.scrollWidth <= width + 1, `${name} at ${width}: horizontal overflow ${result.scrollWidth}`);
        assert.match(result.font, /Oswald/i);
        if (width < 768) assert.ok(result.mainButtons.every((button) => button.height >= 43.5), `${name}: short mobile buttons ${JSON.stringify(result.mainButtons.filter((button) => button.height < 43.5))}`);
        await page.screenshot({ path: path.join(output, `${name}-${width}.png`), fullPage: true });
        evidence.push({ name, ...result });
    };
    const pointerTarget = async (locator, name, width) => {
        await locator.scrollIntoViewIfNeeded();
        await locator.click({ trial: true });
        const result = await locator.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const launcher = document.querySelector('.ai-assistant-launcher').getBoundingClientRect();
            const points = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]];
            return {
                rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                withinViewport: rect.left >= -1 && rect.right <= innerWidth + 1 && rect.top >= -1 && rect.bottom <= innerHeight + 1,
                overlapsLauncher: Math.min(rect.right, launcher.right) > Math.max(rect.left, launcher.left)
                    && Math.min(rect.bottom, launcher.bottom) > Math.max(rect.top, launcher.top),
                samples: points.map(([x, y]) => {
                    const hit = document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y);
                    return { x, y, receivesPointer: Boolean(hit && (element === hit || element.contains(hit))), hit: hit?.tagName };
                }),
            };
        });
        assert.ok(result.withinViewport, `${name} at ${width}: target must be visible after scrolling`);
        if (!name.includes('Ask AI')) assert.equal(result.overlapsLauncher, false, `${name} at ${width}: launcher must not cover target`);
        assert.ok(result.samples.every((point) => point.receivesPointer), `${name} at ${width}: pointer occlusion ${JSON.stringify(result.samples)}`);
        hitTargets.push({ name, width, ...result });
        return result.rect;
    };
    const checkHeaderLauncher = async (name, width) => {
        const launcher = page.locator('.ai-assistant-launcher');
        await launcher.waitFor({ state: 'visible' });
        assert.match(await launcher.getAttribute('aria-label'), /^(Ask AI about .+|Open Sunaar AI)$/);
        const header = await page.locator('.shell-topbar').evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            const selector = '.topbar-menu, .topbar-page, .role-chip, .ai-assistant-launcher, .topbar-signout';
            const children = [...element.querySelectorAll(selector)].filter((item) => item.getClientRects().length).map((item) => {
                const rect = item.getBoundingClientRect();
                return { name: item.className, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
            });
            const title = element.querySelector('.topbar-page-title');
            const style = getComputedStyle(title);
            return { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom, children,
                title: { text: title.textContent, clientWidth: title.clientWidth, scrollWidth: title.scrollWidth, overflow: style.overflow, textOverflow: style.textOverflow } };
        });
        assert.ok(header.left >= -1 && header.right <= width + 1, `${name}: header fits viewport`);
        for (let index = 0; index < header.children.length; index += 1) {
            const current = header.children[index];
            assert.ok(current.left >= header.left - 1 && current.right <= header.right + 1 && current.top >= header.top - 1 && current.bottom <= header.bottom + 1,
                `${name} at ${width}: header item escaped reserved slot: ${current.name}`);
            for (const other of header.children.slice(index + 1)) {
                assert.ok(Math.min(current.right, other.right) <= Math.max(current.left, other.left) + 1
                    || Math.min(current.bottom, other.bottom) <= Math.max(current.top, other.top) + 1,
                `${name} at ${width}: header overlap between ${current.name} and ${other.name}`);
            }
        }
        if (header.title.scrollWidth > header.title.clientWidth) {
            assert.equal(header.title.overflow, 'hidden', 'Long title must remain inside its allocated area');
            assert.equal(header.title.textOverflow, 'ellipsis', 'Clipped long title uses an ellipsis');
        }
        launcherLayouts.push({ name, width, ...header });
        const rect = await pointerTarget(launcher, `${name} Ask AI`, width);
        assert.ok(rect.width >= 43.5 && rect.height >= 43.5, 'Ask AI keeps its touch target');
        await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const dialog = page.getByRole('dialog', { name: 'Sunaar AI', exact: true });
        await dialog.waitFor({ state: 'visible' });
        assert.equal(await launcher.getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.matches('.ai-assistant-launcher'), null, { timeout: 3000 });
        assert.ok(await launcher.evaluate((element) => document.activeElement === element), 'Escape restores launcher focus');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'visible' });
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.matches('.ai-assistant-launcher'), null, { timeout: 3000 });
        assert.ok(await launcher.evaluate((element) => document.activeElement === element), 'Close restores launcher focus');
        await page.mouse.move(0, 0);
        interactions.push(`${name} at ${width}: header slots do not overlap; Ask AI opens by pointer/keyboard and returns focus after close`);
    };
    try {
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}/crm/customer-mis`);
            await page.getByRole('heading', { name: 'Customer MIS', exact: true }).waitFor();
            await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();
            await checkHeaderLauncher('MIS', width);
            await pointerTarget(page.getByRole('button', { name: 'Export customers CSV', exact: true }), 'MIS export', width);
            await pointerTarget(page.getByRole('button', { name: 'Refresh', exact: true }), 'MIS refresh', width);
            if (width < 768) await pointerTarget(page.getByRole('button', { name: 'Customer MIS Filters', exact: true }), 'MIS filter drawer', width);
            await page.evaluate(() => window.scrollTo(0, 0));
            await geometry('mis', width);
            for (const [view, title] of [['showrooms', 'Showrooms'], ['rsos', 'Customer RSOs'], ['monthly', 'Monthly Trend']]) {
                await page.goto(`${base}/crm/customer-mis?view=${view}`);
                await page.getByRole('heading', { name: title, exact: true }).waitFor();
                await page.locator('.customer-mis__contribution-table').getByText(view === 'showrooms' ? 'PREVIEW' : view === 'rsos' ? 'Preview RSO 1' : 'April 2026', { exact: true }).filter({ visible: true }).first().waitFor();
                if (view === 'showrooms') {
                    const tableText = await page.locator('.customer-mis__contribution-table').innerText();
                    assert.ok(tableText.includes('FUTURE') && tableText.includes('Registered, not trading') && tableText.includes('No data'), 'Registered showroom retained with unavailable metrics');
                }
                if (view === 'monthly') {
                    assert.ok((await page.locator('.customer-mis__report-basis').innerText()).includes('Customer groups stay fixed'), 'Monthly cohort basis remains explicit');
                    assert.ok((await page.locator('.customer-mis__contribution-table').innerText()).includes('No data'), 'Missing month does not render as zero');
                }
                await geometry(`mis-${view}`, width);
            }
            await page.goto(`${base}/crm/customer/25/preview`);
            await page.getByRole('button', { name: 'Kitty Accounts', exact: true }).waitFor();
            const callTable = page.locator('.customer360-opportunity-table');
            await callTable.getByText('Kitty installment follow-up', { exact: true }).filter({ visible: true }).waitFor();
            assert.ok((await callTable.innerText()).includes('Overdue'), 'Overdue suggestion date is explicit');
            assert.ok((await callTable.innerText()).includes('Call logging setup pending'), 'Generic suggestions do not imply saving is available');
            assert.ok(!(await page.locator('.customer360-workspace').innerText()).includes('OMITTED-PRIVATE-SOURCE-KEY'), 'Omissions never expose raw source identity');
            await checkHeaderLauncher('Customer360', width);
            await pointerTarget(page.getByRole('button', { name: 'Purchases', exact: true }), 'Customer360 Purchases tab', width);
            for (const label of ['Open scheme call', 'Open occasion call']) {
                await pointerTarget(callTable.getByRole('link', { name: label, exact: true }).filter({ visible: true }), `Opportunity ${label}`, width);
            }
            const details = callTable.getByRole('button', { name: /^Show .* source details$/ }).filter({ visible: true });
            assert.equal(await details.count(), 4, 'Each synthetic opportunity exposes a Details control');
            for (let index = 0; index < await details.count(); index += 1) {
                await pointerTarget(details.nth(index), `Opportunity Details ${index + 1}`, width);
            }
            await details.first().click();
            await callTable.getByText('Suggested date', { exact: true }).filter({ visible: true }).waitFor();
            await callTable.getByRole('button', { name: /^Hide .* source details$/ }).filter({ visible: true }).click();
            await page.evaluate(() => window.scrollTo(0, 0));
            await geometry('profile', width);
            await page.getByRole('button', { name: 'Kitty Accounts', exact: true }).click();
            await page.getByText('P001', { exact: false }).filter({ visible: true }).first().waitFor();
            await geometry('kitty', width);
            await page.getByRole('button', { name: 'Purchases', exact: true }).click();
            await page.getByRole('button', { name: 'Show bill PREVIEW items and payments' }).click();
            await page.getByText('PREVIEW-TAG', { exact: true }).filter({ visible: true }).waitFor();
            const purchaseText = await page.locator('.customer360-workspace').innerText();
            assert.ok(purchaseText.includes('12.5 g') && purchaseText.includes('11.2 g') && purchaseText.includes('0.5 ct'), `Gross/net/diamond weights visible at ${width}`);
            assert.ok(purchaseText.includes('₹2,25,000.00'), `Full bill money keeps two decimals at ${width}`);
            await geometry('bill', width);
            await page.getByRole('button', { name: 'Call History', exact: true }).click();
            await page.getByText('Synthetic callback note.', { exact: false }).filter({ visible: true }).waitFor();
            await geometry('activity', width);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/crm/customer-mis`);
        const search = page.getByRole('searchbox', { name: 'Search Customers', exact: true });
        const noResults = page.getByText('No customers match these filters', { exact: true }).filter({ visible: true });
        await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();
        await search.fill('no-match');
        await noResults.waitFor();
        assert.ok(!new URL(page.url()).searchParams.has('q'), 'Customer search stays out of navigation URL');
        await geometry('mis-no-results', 1440);
        await page.getByRole('button', { name: 'Clear customer search', exact: true }).click();
        await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();
        assert.equal(await search.inputValue(), '');
        assert.ok(await search.evaluate((element) => document.activeElement === element), 'Clear search returns focus to its input');
        interactions.push('Debounced no-results search, private URL, immediate clear and focus restoration');

        const slowResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/crm/customer-mis' && new URL(response.url()).searchParams.get('q') === 'slow-query');
        const slowRequest = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/crm/customer-mis' && new URL(request.url()).searchParams.get('q') === 'slow-query');
        await search.fill('slow-query');
        await slowRequest;
        await search.fill('no-match');
        await search.press('Enter');
        await noResults.waitFor();
        await slowResponse;
        assert.ok(await noResults.isVisible(), 'An older successful request must not replace newer no-results');
        interactions.push('Enter submits immediately and delayed older responses cannot overwrite current search');
        await page.getByRole('button', { name: 'Clear customer search', exact: true }).click();
        await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();

        await search.dispatchEvent('compositionstart');
        await search.fill('composing-fixture');
        await page.waitForTimeout(400);
        assert.equal(requests.filter((request) => request.q === 'composing-fixture').length, 0, 'IME composition must not dispatch an unfinished query');
        const composedRequest = page.waitForRequest((request) => new URL(request.url()).searchParams.get('q') === 'composing-fixture');
        await search.dispatchEvent('compositionend', { data: 'composing-fixture' });
        await composedRequest;
        await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();
        interactions.push('IME composition defers search until composition ends');
        await page.getByRole('button', { name: 'Clear customer search', exact: true }).click();
        const showroom = page.getByRole('combobox', { name: 'Showroom', exact: true });
        await showroom.click();
        await page.getByRole('option', { name: /Registered Showroom/ }).waitFor();
        await page.keyboard.press('Escape');
        assert.equal(await showroom.getAttribute('aria-expanded'), 'false');
        interactions.push('Complete showroom choices include registered non-trading branch; Escape closes dropdown');
        const periodControl = page.getByRole('combobox', { name: 'Period', exact: true });
        await periodControl.click();
        await page.getByRole('option', { name: 'Custom Dates', exact: true }).click();
        assert.ok((await periodControl.innerText()).includes('Custom Dates'), 'Selecting custom period persists even before dates change');
        assert.equal(new URL(page.url()).searchParams.get('period'), 'custom');
        await periodControl.click();
        await page.getByRole('option', { name: 'This Financial Year', exact: true }).click();
        assert.ok((await periodControl.innerText()).includes('This Financial Year'));
        assert.equal(new URL(page.url()).searchParams.has('period'), false);
        interactions.push('Period dropdown preserves explicit Custom Dates mode and resets it when a preset is chosen');

        mode = 'loading';
        await page.goto(`${base}/crm/customer-mis?from=2026-07-01&to=2026-07-31`);
        await page.getByText('Loading page…', { exact: true }).waitFor();
        const initialGate = page.locator('.page-load-boundary__content');
        assert.equal(await initialGate.getAttribute('aria-hidden'), 'true');
        assert.equal(await initialGate.getAttribute('inert'), '');
        await geometry('mis-initial-loading', 1440);
        mode = 'normal';
        releaseLoading.splice(0).forEach((resolve) => resolve());
        await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();
        assert.equal(await initialGate.getAttribute('aria-hidden'), null);
        interactions.push('Initial route waits behind the shared brand loader with content inert until data settles');

        mode = 'loading';
        await search.fill('local-loading-fixture');
        await search.press('Enter');
        const resultsTable = page.locator('.customer-mis__customer-table');
        await resultsTable.locator('.table-skeleton').filter({ visible: true }).waitFor();
        assert.equal(await page.getByText('Loading page…', { exact: true }).count(), 0, 'A settled route keeps subsequent loading local');
        assert.equal(await resultsTable.getAttribute('aria-busy'), 'true');
        const loadingHeight = await resultsTable.locator('.app-data-table__content').evaluate((element) => element.getBoundingClientRect().height);
        await geometry('mis-loading', 1440);
        mode = 'normal';
        releaseLoading.splice(0).forEach((resolve) => resolve());
        await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();
        const loadedHeight = await resultsTable.locator('.app-data-table__content').evaluate((element) => element.getBoundingClientRect().height);
        assert.ok(Math.abs(loadedHeight - loadingHeight) <= 1, `Loading table frame changed from ${loadingHeight} to ${loadedHeight}`);
        interactions.push('Filter loading uses shared skeletons, aria-busy and stable table frame after the initial route settles');

        mode = 'error';
        await page.goto(`${base}/crm/customer-mis?from=2026-08-01&to=2026-08-31`);
        const retry = resultsTable.getByRole('button', { name: /try again/i });
        await retry.waitFor({ timeout: 20000 });
        await geometry('mis-error', 1440);
        mode = 'normal';
        await retry.click();
        await page.getByRole('link', { name: customer.customer_name, exact: true }).first().waitFor();
        interactions.push('Initial API failure preserves layout and retry recovers the report');

        await page.goto(`${base}/crm/customer-mis?from=2026-05-01&to=2026-05-31&branchId=25&rso=100&segment=existing_buyer&page=1`);
        const customerLink = page.getByRole('link', { name: customer.customer_name, exact: true }).first();
        await customerLink.waitFor();
        const returnUrl = page.url();
        await customerLink.click();
        await page.getByRole('button', { name: 'Kitty Accounts', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Back', exact: true }).click();
        await customerLink.waitFor();
        assert.equal(page.url(), returnUrl, 'Profile back restores date/showroom/RSO/group/page');
        interactions.push('Customer profile navigation returns to the exact non-sensitive MIS filter/page URL');

        await page.setViewportSize({ width: 360, height: 900 });
        await page.goto(`${base}/crm/customer-mis`);
        await customerLink.waitFor();
        assert.equal(await page.locator('.customer-mis__filters .app-filter-bar__desktop').isVisible(), false, 'Mobile filters must not also render a desktop stack');
        const filterTrigger = page.getByRole('button', { name: 'Customer MIS Filters', exact: true });
        await filterTrigger.click();
        const drawer = page.getByRole('dialog', { name: 'Customer MIS Filters', exact: true });
        await drawer.waitFor();
        const drawerSearch = drawer.getByRole('searchbox', { name: 'Search Customers', exact: true });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-keyshortcuts') === '/');
        assert.ok(await drawerSearch.evaluate((element) => document.activeElement === element), 'Opening mobile filters focuses customer search');
        assert.equal(await page.locator('body').evaluate((element) => element.style.overflow), 'hidden');
        await drawer.getByRole('combobox', { name: 'Showroom', exact: true }).click();
        await drawer.getByRole('option', { name: /Registered Showroom/ }).waitFor();
        await page.keyboard.press('Escape');
        assert.ok(await drawer.isVisible(), 'First Escape closes nested dropdown, preserving the filter drawer');
        await drawer.getByRole('button', { name: 'Show results', exact: true }).focus();
        await page.keyboard.press('Tab');
        const drawerTabFocus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent, label: document.activeElement?.getAttribute('aria-label') }));
        assert.ok(await drawer.getByRole('button', { name: 'Close', exact: true }).evaluate((element) => document.activeElement === element), `Tab cycles inside the modal filter panel: ${JSON.stringify(drawerTabFocus)}`);
        await geometry('mis-mobile-filters', 360);
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-haspopup') === 'dialog');
        assert.ok(await filterTrigger.evaluate((element) => document.activeElement === element), 'Closing filters restores the trigger focus');
        assert.notEqual(await page.locator('body').evaluate((element) => element.style.overflow), 'hidden');
        await page.keyboard.press('/');
        await drawer.waitFor();
        await drawer.getByRole('button', { name: 'Close', exact: true }).click();
        await drawer.waitFor({ state: 'hidden' });
        interactions.push('Mobile filters: no duplicate stack, search focus, nested Escape, Tab trap, scroll lock, focus restoration and / shortcut');

        mode = 'unknown';
        await page.goto(`${base}/crm/customer-mis`);
        await page.getByText('Available sales data only.', { exact: true }).waitFor();
        const missingMetrics = await page.locator('.customer-mis__metrics .kpi__value').allTextContents();
        assert.deepEqual(missingMetrics, ['No data', 'No data', 'No data', 'No data'], 'Missing financial source values must not become zero');
        await page.getByText('Purchase history incomplete', { exact: true }).filter({ visible: true }).waitFor();
        assert.ok(await page.getByText('Purchase evidence incomplete', { exact: true }).filter({ visible: true }).count() > 0);
        assert.deepEqual(await page.locator('.customer-mis__kitty dd').allTextContents(), ['No data', 'No data', 'No data']);
        await geometry('mis-unknown', 360);
        await page.goto(`${base}/crm/customer/25/preview`);
        await page.getByRole('button', { name: 'Purchases', exact: true }).waitFor();
        assert.deepEqual((await page.locator('.customer360-workspace .kpi__value').allTextContents()).slice(0, 4), ['No data', 'No data', 'No data', 'No data']);
        await page.getByRole('button', { name: 'Purchases', exact: true }).click();
        await page.getByText('Purchase data unavailable', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await page.getByText('No linked purchases yet', { exact: true }).filter({ visible: true }).count(), 0);
        await geometry('profile-unknown', 360);
        interactions.push('Missing financial/Kitty coverage stays No data in MIS and profile, with an incomplete-history group instead of no-purchase');

        mode = 'missing-master';
        await page.goto(`${base}/crm/customer-mis`);
        await page.getByText('Profile awaiting customer sync', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await page.getByRole('link', { name: customer.customer_name, exact: true }).count(), 0, 'Missing-master rows do not open a broken profile');
        interactions.push('Missing customer master preserves its row while explaining unavailable profile navigation');

        mode = 'normal';
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/crm/customer-mis?view=rsos&from=2026-04-01&to=2026-09-11`);
        const contributionTable = page.locator('.customer-mis__contribution-table');
        await contributionTable.getByText('Preview RSO 1', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await contributionTable.locator('tbody > tr').count(), 15, 'Contribution lists render fixed 15 rows');
        await contributionTable.getByRole('button', { name: /next page/i }).click();
        await contributionTable.getByText('Preview RSO 18', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await contributionTable.locator('tbody > tr').count(), 3);
        const viewPicker = page.getByRole('combobox', { name: 'Report View', exact: true });
        await viewPicker.click();
        await page.getByRole('option', { name: 'Showrooms', exact: true }).click();
        await page.getByRole('heading', { name: 'Showrooms', exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('view'), 'showrooms');
        interactions.push('Report selector persists view; contribution lists keep attached fixed-15 pagination');

        await showroom.click();
        const showroomSearch = page.getByRole('textbox', { name: 'Search Showroom', exact: true });
        await showroomSearch.fill('Registered');
        await page.getByRole('option', { name: /Registered Showroom/ }).click();
        await page.getByRole('button', { name: 'Clear search', exact: true }).click();
        await page.getByRole('option', { name: /PREVIEW.*Preview Showroom/ }).click();
        assert.equal(await page.getByRole('option', { selected: true }).count(), 2, 'Showroom multi-select retains both selections');
        assert.deepEqual(new URL(page.url()).searchParams.get('branchIds').split(',').sort(), ['25', '26']);
        await geometry('mis-multiselect', 1440);
        await page.keyboard.press('Escape');
        interactions.push('Showroom search, explicit clear and multi-selection use the shared dropdown and retain registered branches');

        await search.fill('private-export-search');
        await search.press('Enter');
        const exportButton = page.getByRole('button', { name: 'Export customers CSV', exact: true });
        await page.waitForFunction(() => ![...document.querySelectorAll('button')].find((button) => button.textContent.includes('Export customers CSV'))?.disabled);
        const downloadPromise = page.waitForEvent('download');
        await exportButton.click();
        const download = await downloadPromise;
        assert.equal(download.suggestedFilename(), 'customer-mis-2026-04-01-to-2026-09-11.csv');
        const exportPath = path.join(output, 'synthetic-customer-export.csv');
        await download.saveAs(exportPath);
        assert.equal(await fs.readFile(exportPath, 'utf8'), exportedCsv, 'Server CSV Blob downloads byte-for-byte, with full amounts and unknown source markers');
        assert.equal(exportRequests.at(-1).q, 'private-export-search');
        assert.equal(exportRequests.at(-1).branchIds, '25,26', 'CSV uses the same complete showroom selection as the report');
        assert.equal(exportRequests.at(-1).page, undefined, 'Full export omits the current customer page');
        assert.equal(exportRequests.at(-1).view, undefined, 'Full customer export is independent of contribution view');
        assert.ok(!new URL(page.url()).searchParams.has('q'));
        interactions.push('Full filtered CSV uses dedicated endpoint, preserves server bytes and does not leak customer search to navigation URL');

        mode = 'export-error';
        await exportButton.click();
        await page.getByText('CSV could not be downloaded. Try Export customers CSV again.', { exact: true }).waitFor();
        mode = 'normal';
        const retryDownload = page.waitForEvent('download');
        await exportButton.click();
        await (await retryDownload).saveAs(path.join(output, 'synthetic-customer-export-retry.csv'));
        assert.equal(await page.getByText('CSV could not be downloaded. Try Export customers CSV again.', { exact: true }).count(), 0);
        mode = 'export-loading';
        const downloadsBeforeCancel = downloadCount;
        const pendingExportRequest = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/crm/customer-mis/export');
        await exportButton.click();
        await pendingExportRequest;
        await page.getByRole('button', { name: 'Cancel export', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Cancel export', exact: true }).click();
        assert.equal(await page.getByRole('button', { name: 'Cancel export', exact: true }).count(), 0);
        mode = 'normal';
        releaseExport.splice(0).forEach((resolve) => resolve());
        await page.waitForTimeout(200);
        assert.equal(downloadCount, downloadsBeforeCancel, 'Cancelled export cannot produce a stale download');
        interactions.push('CSV failure retry recovers; long export can be cancelled without a stale download');

        mode = 'normal';
        await page.setViewportSize({ width: 360, height: 900 });
        await page.goto(`${base}/crm/customer/25/preview`);
        const opportunitiesTable = page.locator('.customer360-opportunity-table');
        await opportunitiesTable.getByText('Upcoming Kitty draw', { exact: true }).filter({ visible: true }).waitFor();
        await opportunitiesTable.getByRole('button', { name: 'Show Upcoming Kitty draw source details', exact: true }).filter({ visible: true }).click();
        await page.getByText('Calling window ends', { exact: true }).filter({ visible: true }).waitFor();
        assert.ok((await page.locator('#customer360-call-opportunities').innerText()).includes('Collection suggestions use installment estimates'));
        await geometry('profile-opportunity-details', 360);

        for (const [stateMode, emptyTitle] of [['opportunities-unavailable', 'Call opportunities unavailable'], ['opportunities-unavailable-mode', 'Call opportunities unavailable'], ['opportunities-empty', 'No call suggestions from available records'], ['opportunities-omitted', 'No call suggestions from available records']]) {
            mode = stateMode;
            await page.goto(`${base}/crm/customer/25/preview`);
            await opportunitiesTable.getByText(emptyTitle, { exact: true }).filter({ visible: true }).waitFor();
            if (stateMode.startsWith('opportunities-unavailable')) assert.equal(await opportunitiesTable.getByText('No call suggestions from available records', { exact: true }).count(), 0);
            if (stateMode === 'opportunities-unavailable-mode') {
                await page.getByText('The active showroom and customer source could not be verified.', { exact: true }).waitFor();
                assert.equal(await opportunitiesTable.getByRole('link').count(), 0, 'Unavailable source mode never exposes stale call actions');
            }
            if (stateMode === 'opportunities-omitted') {
                await page.getByText('Purchase evidence is incomplete; inactivity suggestions need coverage since the last purchase.', { exact: true }).waitFor();
                assert.ok(!(await page.locator('.customer360-workspace').innerText()).includes('OMITTED-PRIVATE-SOURCE-KEY'));
            }
            await geometry(`profile-${stateMode}`, 360);
        }
        interactions.push('Call suggestions distinguish unavailable, empty and omitted-source states; source details and installment-estimate qualification remain visible');

        for (const months of [3, 6, 12]) {
            mode = `inactivity-${months}`;
            await page.goto(`${base}/crm/customer/25/preview`);
            await opportunitiesTable.getByText(`Shopping inactivity · ${months} months`, { exact: true }).filter({ visible: true }).waitFor();
            assert.equal(await opportunitiesTable.getByRole('link').count(), 0, 'Inactivity has no generic call save link');
        }
        mode = 'opportunities-unsafe-link';
        await page.goto(`${base}/crm/customer/25/preview`);
        await opportunitiesTable.getByText('Call logging setup pending', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await opportunitiesTable.getByRole('link').count(), 0, 'Source actions cannot navigate outside existing calling routes');
        interactions.push('All three server-provided inactivity bands render as suggestions; generic and untrusted actions remain non-interactive');

        mode = 'opportunities-many';
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/crm/customer/25/preview`);
        await opportunitiesTable.getByText('Kitty draw reminder 1', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await opportunitiesTable.locator('tbody > tr').count(), 15);
        await opportunitiesTable.getByRole('button', { name: 'Next page', exact: true }).click();
        await opportunitiesTable.getByText('Kitty draw reminder 16', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await opportunitiesTable.locator('tbody > tr').count(), 1);
        interactions.push('Call opportunities use the canonical attached fixed-15 pager');

        mode = 'normal';
        await page.goto(`${base}/crm/customer-mis?from=2026-04-01&to=2026-09-11&branchIds=25,26&view=customers`);
        await customerLink.waitFor();
        const originalMisUrl = page.url();
        await customerLink.click();
        const schemeOpportunity = opportunitiesTable.getByRole('link', { name: 'Open scheme call', exact: true }).filter({ visible: true });
        await schemeOpportunity.waitFor();
        assert.equal(await schemeOpportunity.getAttribute('href'), '/crm/scheme-calling?taskId=42');
        await schemeOpportunity.click();
        await page.getByRole('button', { name: 'Back to Customer 360', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Back to Customer 360', exact: true }).click();
        await opportunitiesTable.getByText('Kitty installment follow-up', { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Overview', exact: true }).getAttribute('aria-pressed'), 'true');
        const occasionOpportunity = opportunitiesTable.getByRole('link', { name: 'Open occasion call', exact: true }).filter({ visible: true });
        assert.equal(await occasionOpportunity.getAttribute('href'), '/crm/celebrations?branchId=25&custId=preview&from=2026-09-11&to=2026-09-11');
        await occasionOpportunity.click();
        await page.getByRole('button', { name: 'Back to Customer 360', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Back to Customer 360', exact: true }).click();
        await opportunitiesTable.getByText('Kitty installment follow-up', { exact: true }).filter({ visible: true }).waitFor();
        await page.getByRole('button', { name: 'Back', exact: true }).click();
        await customerLink.waitFor();
        assert.equal(new URL(page.url()).pathname, new URL(originalMisUrl).pathname);
        assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), Object.fromEntries(new URL(originalMisUrl).searchParams), 'Existing call links preserve Overview and the original MIS return filters');
        interactions.push('Only exact existing scheme/occasion actions open; both return to Overview and preserve the original MIS filters');
        assert.deepEqual(errors, [], 'No runtime page exceptions');
        await fs.writeFile(path.join(output, 'browser-report.json'), JSON.stringify({ passed: true, evidence, interactions, hitTargets, launcherLayouts, errors, failedRequests }, null, 2));
        console.log(JSON.stringify({ passed: true, checks: evidence.length, interactionChecks: interactions.length, hitTargetChecks: hitTargets.length, headerLayouts: launcherLayouts.length, widths: [360, 390, 430, 768, 1024, 1280, 1440], output }));
    } catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
        console.error(JSON.stringify({ url: page.url(), errors, failedRequests: failedRequests.slice(-15), body: (await page.locator('body').innerText()).slice(0, 2400), failure: error.message }));
        throw error;
    } finally {
        releaseLoading.splice(0).forEach((resolve) => resolve());
        releaseExport.splice(0).forEach((resolve) => resolve());
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await context.close();
        await browser.close();
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
