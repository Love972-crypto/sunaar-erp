import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const head = (actual, target = null) => ({ actual, target, state: target == null ? 'not-set' : 'set',
    coverage: actual != null, achievement_pct: actual != null && target > 0 ? Math.round(actual / target * 1000) / 10 : null,
    actual_unit: 'INR', target_unit: 'INR', is_ratio: false, tiers: [] });
const store = (id, actual, target, state = 'data_present') => ({ branch_id: id, branch_code: `QA${id}`,
    branch_name: id === 1 ? 'Observed showroom with a deliberately long name to verify mobile layout' : `Synthetic showroom ${id}`,
    coverage_state: state, coverage: state === 'data_present', has_actuals: state === 'data_present',
    active_since: state === 'registered' ? null : state === 'not_open' ? '2027-01-01' : '2025-01-01',
    heads: { sale: head(actual, target), diamond: head(actual == null ? null : 0), antique: head(actual == null ? null : 0), kitty: head(id === 1 ? 0 : null) } });
const stores = [store(1, 100.25, 200), store(2, 900, null), store(3, null, 1000, 'missing'),
    store(4, null, null, 'registered'), store(5, null, 1000, 'not_open'), store(6, 0, 100),
    ...Array.from({ length: 45 }, (_, i) => store(i + 7, null, null, 'missing'))];
const rsos = [{ branch_code: 'QA1', rso_key: 'E:42', emp_code: '42', rso_name: 'Synthetic RSO', heads: { sale: head(0, 100), kitty: head(null, 100), collection: head(null, 100) } }];
const report = { fixtureOnly: true, checks: [], pageErrors: [] };
let mode = 'success', releaseSlow, slowPromise;
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture' };
    await context.addInitScript(value => { localStorage.setItem('sunaar.token', 'isolated-test-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(value)); }, user);
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        let data = { rows: [], resources: [], count: 0 };
        if (url.pathname === '/api/auth/me') data = { user };
        if (url.pathname === '/api/targets/dashboard') {
            const current = url.searchParams.get('month') === month;
            if (current && mode === 'slow') await slowPromise;
            if ((current && mode === 'error') || (!current && mode === 'previous-error')) return route.fulfill({ status: 503, json: { message: 'Synthetic achievement unavailable' } });
            data = { scheme: mode === 'no-scheme' ? null : { id: 1, status: 'draft' },
                coverage: { basis: 'observed_records', completeness: 'unverified' },
                stores: mode === 'empty' ? [] : current ? stores : [store(1, 50, 200)], rsos: current ? rsos : [] };
        }
        return route.fulfill({ status: 200, json: data });
    });
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push(error.message));
    const visit = async () => {
        await page.goto(`${base}/sales/achievement`);
        await page.locator('#tgx-perf').waitFor({ timeout: 30000 });
        await page.evaluate(() => document.fonts.ready);
    };
    const section = page.locator('.sov-card.has-footer');
    const card = id => section.locator('.tva-rso-card').filter({ has: page.locator('.tva-perf-id', { hasText: new RegExp(`^QA${id}$`) }) });
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await visit();
        await section.getByText('Registered · not yet trading', { exact: true }).waitFor();
        assert.equal(await section.locator('.tva-rso-card').count(), 50);
        assert.match(await card(3).innerText(), /No data.*Achievement unavailable/s);
        assert.match(await card(6).innerText(), /0%/);
        assert.match(await card(2).innerText(), /Sale target not set/);
        await card(4).getByRole('button').focus();
        await page.keyboard.press('Enter');
        await card(4).getByText('Not set', { exact: true }).first().waitFor();
        assert.equal(await card(4).locator('.tva-mini').count(), 4);
        assert.equal(await card(4).getByText('₹0', { exact: true }).count(), 0);
        const focused = await card(4).getByRole('button').evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow, height: el.getBoundingClientRect().height }));
        assert.ok(focused.outline !== 'none' || focused.shadow !== 'none');
        if (width <= 430) assert.ok(focused.height >= 44);
        const geometry = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
            fields: [...document.querySelectorAll('.tva-mini')].map(el => ({ width: el.clientWidth, scroll: el.scrollWidth })) }));
        assert.ok(geometry.scroll <= width + 1, `Page overflow at ${width}`);
        assert.ok(geometry.fields.every(el => el.scroll <= el.width + 1), `Mini head overflow at ${width}`);
        await section.getByRole('button', { name: 'Next page', exact: true }).click();
        await card(51).waitFor();
        assert.equal(await section.locator('.tva-rso-card').count(), 1);
        await section.getByRole('button', { name: 'First page', exact: true }).click();
        await card(1).waitFor();
        if ([360, 1440].includes(width)) {
            await card(1).getByRole('button').click();
            await card(1).locator('.tva-mini').first().waitFor();
            await page.waitForFunction(() => [...document.querySelectorAll('.tva-rso-body')].every(body => {
                const grid = body.querySelector('.tva-perf-grid');
                return !grid || grid.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1;
            }));
            await section.screenshot({ path: path.join(output, `target-dashboard-${width}.png`) });
        }
        report.checks.push({ width, roster: 'pass', missingVsZero: 'pass', expansionKeyboard: 'pass', pagination: 'pass', geometry: 'pass' });
    }
    const saleKpi = page.locator('.kpi').filter({ has: page.locator('.kpi__label', { hasText: /^Sale$/ }) });
    assert.match(await saleKpi.innerText(), /33\.4%/);
    assert.match(await saleKpi.innerText(), /100\.5%/);
    assert.match(await saleKpi.innerText(), /1 same showrooms/);
    await section.getByRole('textbox', { name: 'Search', exact: true }).fill('QA1');
    const download = page.waitForEvent('download');
    await section.getByRole('button', { name: 'Download CSV', exact: true }).click();
    const file = await download;
    const csv = await fs.readFile(await file.path(), 'utf8');
    assert.match(csv, /100\.25/);assert.match(csv, /^\uFEFF?# Report,/);
    assert.match(csv, /Coverage/);
    assert.doesNotMatch(csv, /QA2,/);
    report.checks.push({ width: 1920, aggregates: 'paired attainment and common-branch MoM', csv: 'filtered rows, decimals and null blanks retained' });
    await section.getByRole('textbox', { name: 'Search', exact: true }).fill('no-match');
    await section.getByText('No match for “no-match”.', { exact: true }).waitFor();
    await section.getByRole('button', { name: 'Clear search', exact: true }).click();
    await section.getByRole('button', { name: 'Salespeople (1)', exact: true }).click();
    await section.locator('.tva-rso-card').getByRole('button').click();
    assert.match(await section.innerText(), /Kitty.*No data.*Collection.*No data/is);
    mode = 'no-scheme';
    await visit();
    await page.getByText(/Targets are not set for/).waitFor();
    await card(1).waitFor();
    report.checks.push({ schemeMissing: 'actual showroom rows retained', rsoMissing: 'collection and Kitty unavailable rather than zero' });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow'; slowPromise = new Promise(resolve => { releaseSlow = resolve; });
        await visit();
        const body = section.locator('.target-performance-body');
        await body.locator('.bar-list-skeleton').waitFor();
        const loading = (await body.boundingBox()).height;
        mode = 'empty'; releaseSlow();
        await section.getByText('No authorized showrooms are available.', { exact: true }).waitFor();
        const empty = (await body.boundingBox()).height;
        mode = 'error'; await visit();
        await section.getByRole('button', { name: 'Retry achievement', exact: true }).waitFor({ timeout: 25000 });
        const error = (await body.boundingBox()).height;
        assert.ok(Math.abs(loading - empty) <= 1 && Math.abs(empty - error) <= 1, `${width} state frames differ: ${loading}/${empty}/${error}`);
        mode = 'success'; await section.getByRole('button', { name: 'Retry achievement', exact: true }).click();
        await card(1).waitFor();
        report.checks.push({ width, loading, empty, error, retry: 'pass' });
    }
    mode = 'previous-error'; await visit();
    await page.getByRole('button', { name: 'Retry comparison', exact: true }).waitFor();
    await card(1).waitFor();
    mode = 'success'; await page.getByRole('button', { name: 'Retry comparison', exact: true }).click();
    await page.getByRole('button', { name: 'Retry comparison', exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual(report.pageErrors, []);
    report.checks.push({ independentComparisonRetry: 'pass', pageErrors: 0 });
    console.log(JSON.stringify(report, null, 2));
} finally {
    releaseSlow?.();
    await fs.writeFile(path.join(output, 'target-dashboard-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
