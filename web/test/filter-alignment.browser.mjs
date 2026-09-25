import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { assertPhoneLayout, PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'filter-alignment-failure.png');
const report = { fixtureOnly: true, widths: [], cases: [], chips: [], errors: [], requests: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) {
            report.requests.push(url.pathname); return route.abort();
        }
        return route.continue();
    });
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', error => report.errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    await page.goto(`${base}/test/fixtures/filter-alignment.html`);
    await page.getByRole('heading', { name: 'Shared filter alignment', exact: true }).waitFor();
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => { await document.fonts.ready; });
        // Retired: pre-batch-18 design (small actions >= 36px under a mouse; the anvatrix sm button is 28px on a fine pointer).
        // Kept: on a phone (a touch screen) every small action is a 44px target.
        await cdp.send('Emulation.setTouchEmulationEnabled', width < 768 ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        if (width < 768) {
            assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true, 'touch screen emulated');
            const smallActions = await page.getByTestId('small-mobile-actions').locator('.ax-btn').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
            assert.ok(smallActions.length === 4 && smallActions.every(height => Math.round(height) >= 44), `Small Anvatrix actions at ${width}: ${smallActions}`);
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Page overflow at ${width}`);
        for (const name of ['training', 'activity', 'staff', 'sales', 'mixed', 'stock']) {
            const host = page.locator(`[data-case="${name}"]`);
            const tools = host.locator('.ax-appbar-tools');
            assert.equal(await tools.count(), 1, `${name} Tools row at ${width}`);
            if (width < 600) {
                const fab = page.locator('.ax-fab-extended').filter({ hasText: 'Filters' });
                await fab.first().waitFor().catch(() => {}); // the phone layout applies after the resize settles
                assert.ok(await fab.count() >= 1, `${name} phone Filters FAB at ${width}`);
            }
            report.cases.push({ width, name, state: 'tools' });
        }
        /* Phone layout probe (owner, 24-Sep-2026): every shared Tools bar on
           this page keeps its controls on one top edge and height, inside the
           viewport, 44px on touch. This synthetic page has no Shell, so the
           Filters FAB is not pinned to a phone screen here: the floating check
           belongs to the in-app fixtures (crm-registers, crm-phone-tables). */
        if (PHONE_WIDTHS.includes(width)) {
            report.phoneLayout = report.phoneLayout || [];
            await assertPhoneLayout(page, `filter alignment ${width}`, {
                results: report.phoneLayout,
                checks: ['overflow', 'edges', 'rows', 'touch'],
            });
        }
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `filter-alignment-${width}.png`), fullPage: true, timeout: 45000 });
        report.widths.push(width);
    }

    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await page.goto(`${base}/test/fixtures/filter-chips.html`);
    await page.getByRole('heading', { name: 'Shared filter chips', exact: true }).waitFor();
    for (const width of [360, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => { await document.fonts.ready; });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Chips page overflow at ${width}`);
        for (const name of ['toolbar', 'many', 'body']) {
            const host = page.locator(`[data-case="${name}"]`);
            assert.equal(await host.locator('.ax-appbar-tools').count(), 1, `${name} Tools at ${width}`);
            report.chips.push({ width, name, tools: true });
        }
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `filter-chips-${width}.png`), fullPage: true, timeout: 45000 });
    }
    report.pass = true;
} catch (error) {
    report.errors.push(error.message);
    if (page) await page.screenshot({ path: path.join(output, 'filter-alignment-failure.png'), fullPage: true, timeout: 45000 }).catch(() => {});
    throw error;
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'filter-alignment-browser.json'), JSON.stringify(report, null, 2));
}
