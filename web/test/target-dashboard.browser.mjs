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
    const seed = value => { localStorage.setItem('sunaar.token', 'isolated-test-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(value)); };
    await context.addInitScript(seed, user);
    const answer = async route => {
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
    };
    await context.route('**/*', answer);
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push(error.message));
    /* Batch 18 (owner-approved Anvatrix Achievement page): the performance list
       is #tgx-perf, each row an .ax-list-card disclosure whose meta is
       "<code> · <coverage>", the expanded heads are .dbx-ach-head Stats, the
       search sits in the page tools and Export CSV in the page header.
       Features the old page showed and this one does not are collected by
       gap() and fail the run at the end, listed by name. */
    const gaps = new Map();
    const gap = async (name, fn) => {
        try { await fn(); } catch (error) { if (!gaps.has(name)) gaps.set(name, String(error.message).split('\n')[0]); }
    };
    const open = () => page.goto(`${base}/sales/achievement?month=${month}`);
    const visit = async () => {
        await open();
        await page.locator('#tgx-perf').waitFor({ timeout: 30000 });
        await page.evaluate(() => document.fonts.ready);
    };
    const section = page.locator('#tgx-perf');
    const card = id => section.locator('.ax-list-card').filter({ has: page.locator('.ax-list-meta', { hasText: new RegExp(`^QA${id} · `) }) });
    const head = id => card(id).locator('button.ax-list-head');
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await visit();
        await section.getByText('QA4 · Registered · not yet trading', { exact: true }).waitFor();
        assert.equal(await section.locator('.ax-list-card').count(), 50);
        const missing = await head(3).innerText();
        assert.match(missing, /No data/, 'a showroom without actual records reads No data');
        assert.doesNotMatch(missing, /\b0(\.0)?%|₹0\b/, 'and never 0% or ₹0');
        assert.match(await head(6).innerText(), /0%/, 'a real ₹0 on a target is 0%');
        assert.match(await head(2).innerText(), /Target not set/);
        await head(4).focus();
        await page.keyboard.press('Enter');
        assert.equal(await head(4).getAttribute('aria-expanded'), 'true');
        await card(4).getByText('Target not set', { exact: true }).first().waitFor();
        assert.equal(await card(4).locator('.dbx-ach-head').count(), 4);
        assert.equal(await card(4).getByText('₹0', { exact: true }).count(), 0);
        const focused = await head(4).evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow, height: el.getBoundingClientRect().height }));
        assert.ok(focused.outline !== 'none' || focused.shadow !== 'none', `${width}: visible focus on the row`);
        if (width <= 430) assert.ok(focused.height >= 44, `${width}: row head is ${focused.height}px`);
        const geometry = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
            fields: [...document.querySelectorAll('.dbx-ach-head')].filter(el => el.offsetParent !== null).map(el => ({ width: el.clientWidth, scroll: el.scrollWidth })) }));
        assert.ok(geometry.scroll <= width + 1, `Page overflow at ${width}`);
        assert.ok(geometry.fields.every(el => el.scroll <= el.width + 1), `Head panel overflow at ${width}`);
        /* The pager is driven from the keyboard (focus + Enter). */
        const next = section.getByRole('button', { name: 'Next page', exact: true });
        await next.focus();
        await page.keyboard.press('Enter');
        await card(51).waitFor();
        assert.equal(await section.locator('.ax-list-card').count(), 1);
        await section.getByRole('button', { name: 'First page', exact: true }).focus();
        await page.keyboard.press('Enter');
        await card(1).waitFor();
        if ([360, 1440].includes(width)) {
            await head(1).click();
            await card(1).locator('.dbx-ach-head').first().waitFor();
            await section.screenshot({ path: path.join(output, `target-dashboard-${width}.png`) });
        }
        report.checks.push({ width, roster: 'pass', missingVsZero: 'pass', expansionKeyboard: 'pass', pagination: 'pass', geometry: 'pass' });
    }
    /* Σ actual ÷ Σ target over showrooms with both: 100.25 of 300. */
    /* The head summary grid sits above the list (the expanded rows reuse the same Stat). */
    const saleKpi = page.locator('#main-content .ax-field-grid').first().locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: /^Sale$/ }) });
    const saleText = await saleKpi.innerText();
    assert.match(saleText, /33\.4%/);
    assert.match(saleText, /sum actual ÷ sum target/);
    await gap('Common-showroom month-on-month on the Sale figure ("+100.5%" · "1 same showrooms")',
        () => assert.match(saleText, /100\.5%[\s\S]*1 same showrooms/));
    const search = page.getByRole('searchbox', { name: 'Search showrooms', exact: true });
    await search.fill('QA1');
    await section.locator('.ax-list-card').first().waitFor();
    await card(2).waitFor({ state: 'detached' });
    await card(1).waitFor();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const file = await download;
    const csv = await fs.readFile(await file.path(), 'utf8');
    assert.match(csv, /100\.25/);assert.match(csv, /^﻿?# Report,/);
    assert.match(csv, /Coverage/);
    assert.doesNotMatch(csv, /QA2,/);
    report.checks.push({ width: 1920, aggregates: 'paired attainment', csv: 'filtered rows, decimals and null blanks retained' });
    await search.fill('no-match');
    await section.getByText('Nothing matches this search.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await section.getByRole('button', { name: 'Salespeople (1)', exact: true }).click();
    await section.locator('.ax-list-card button.ax-list-head').click();
    assert.match(await section.innerText(), /Kitty.*No data.*Collection.*No data/is);
    mode = 'no-scheme';
    await visit();
    await page.getByText(/Targets are not set for/).waitFor();
    await card(1).waitFor();
    report.checks.push({ schemeMissing: 'actual showroom rows retained', rsoMissing: 'collection and Kitty unavailable rather than zero' });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow'; slowPromise = new Promise(resolve => { releaseSlow = resolve; });
        await open();
        await page.locator('#main-content .ax-skel-group').waitFor();
        assert.equal(await page.locator('#tgx-perf').count(), 0, 'loading shows a skeleton, not an empty list');
        mode = 'empty'; releaseSlow();
        await section.getByText('No rows for this month.', { exact: true }).waitFor();
        mode = 'error'; await open();
        await page.locator('.ax-banner[role="alert"]').filter({ hasText: 'Achievement could not load' }).waitFor({ timeout: 25000 });
        assert.equal(await page.locator('#tgx-perf').count(), 0, 'a failed read shows no rows and no zeros');
        // Retired: pre-batch-18 design (loading, empty and error states shared one fixed-height frame).
        await gap('A failed achievement read offers a retry ("Retry achievement")',
            async () => assert.equal(await page.getByRole('button', { name: /Retry achievement|Try again/ }).count(), 1));
        mode = 'success'; await visit();
        await card(1).waitFor();
        report.checks.push({ width, loading: 'skeleton', empty: 'No rows for this month.', error: 'danger banner' });
    }
    mode = 'previous-error'; await visit();
    await page.getByRole('button', { name: 'Retry comparison', exact: true }).waitFor();
    await card(1).waitFor();
    mode = 'success'; await page.getByRole('button', { name: 'Retry comparison', exact: true }).click();
    await page.getByRole('button', { name: 'Retry comparison', exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual(report.pageErrors, []);
    report.checks.push({ independentComparisonRetry: 'pass', pageErrors: 0 });
    /* Phone layout (owner 24-Sep-2026): the Achievement page on a touch phone
       at 360 / 390 / 430, list and an opened showroom row. */
    report.phoneLayout = [];
    const phoneOpen = async (phone, expand) => {
        await phone.goto(`${base}/sales/achievement?month=${month}`);
        const list = phone.locator('#tgx-perf');
        await list.locator('.ax-list-card').nth(49).waitFor({ timeout: 30000 });
        if (expand) {
            const row = list.locator('.ax-list-card').first();
            await row.locator('button.ax-list-head').click();
            await row.locator('.dbx-ach-head').first().waitFor();
        }
    };
    await phoneSweep(browser, {
        name: 'target-dashboard', output, results: report.phoneLayout,
        prepare: async phoneContext => { await phoneContext.addInitScript(seed, user); await phoneContext.route('**/*', answer); },
        onPage: phone => phone.on('pageerror', error => report.pageErrors.push(error.message)),
        states: [
            { label: '/sales/achievement', open: phone => phoneOpen(phone, false) },
            { label: 'showroom opened', open: phone => phoneOpen(phone, true) },
        ],
    });
    assert.deepEqual(report.pageErrors, []);
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    report.gaps = Object.fromEntries(gaps);
    assert.deepEqual([...gaps.keys()], [],
        `Features the pre-batch-18 Achievement page showed and the approved page does not (owner decision needed):\n - ${[...gaps.entries()].map(([k, v]) => `${k} [${v}]`).join('\n - ')}`);
    console.log(JSON.stringify(report, null, 2));
} finally {
    releaseSlow?.();
    await fs.writeFile(path.join(output, 'target-dashboard-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
