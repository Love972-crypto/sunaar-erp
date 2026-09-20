import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'filter-alignment-failure.png');
const report = { fixtureOnly: true, widths: [], cases: [], chips: [], errors: [], requests: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
const controlSelector = '.app-searchbar > input, .app-input-shell, .ss-trigger, .date-display-input-wrap, .app-filter-bar__actions > .app-button, .app-filter-bar__fields > .app-button';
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
    await page.goto(`${base}/test/fixtures/filter-alignment.html`);
    await page.getByRole('heading', { name: 'Shared filter alignment', exact: true }).waitFor();
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => { await document.fonts.ready; });
        const smallActions = await page.getByTestId('small-mobile-actions').locator('.app-button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
        assert.ok(smallActions.every(height => height === (width < 768 ? 44 : 36)), `Small actions at ${width}: ${smallActions}`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Page overflow at ${width}`);
        if (width >= 768) {
            for (const state of ['normal', 'error']) {
                if (state === 'error') await page.getByRole('button', { name: 'Toggle errors', exact: true }).click();
                for (const name of ['training', 'activity', 'staff', 'sales', 'mixed', 'stock']) {
                    const host = page.locator(`[data-case="${name}"] .app-filter-bar__desktop`);
                    const controls = await host.evaluate((node, selector) => {
                        const parent = node.getBoundingClientRect();
                        return [...node.querySelectorAll(selector)].filter(item => item.checkVisibility()).map(item => {
                            const box = item.getBoundingClientRect();
                            return { label: item.getAttribute('aria-label') || item.textContent.trim(), y: box.y - parent.y, height: box.height, right: box.right, left: box.left };
                        });
                    }, controlSelector);
                    assert.ok(controls.length >= 3, `${name} controls are visible`);
                    assert.ok(controls.every(item => item.height === 44), `${name}/${state}/${width} equal44 height: ${JSON.stringify(controls)}`);
                    if (width >= 1280 || ['training', 'mixed', 'stock'].includes(name)) {
                        assert.ok(controls.every(item => Math.abs(item.y - controls[0].y) <= 1), `${name}/${state}/${width} aligned row: ${JSON.stringify(controls)}`);
                    }
                    assert.ok(controls.every(item => item.left >= 0 && item.right <= width), `${name} control overflow at ${width}`);
                    if (name === 'stock') assert.ok(await host.locator('.app-field__label').evaluate(node => node.scrollWidth <= node.clientWidth), 'Inline sort label stays readable');
                    const record = { width, name, state, controls };
                    if (state === 'error') {
                        const normal = report.cases.find(item => item.width === width && item.name === name && item.state === 'normal');
                        // Error messages may grow a preceding grid row; controls in the first row stay fixed.
                        assert.equal(controls[0].y, normal.controls[0].y, `${name} first row shifted for validation`);
                    }
                    report.cases.push(record);
                }
            }
            await page.getByRole('button', { name: 'Toggle errors', exact: true }).click();
        } else {
            for (const name of ['training', 'activity', 'staff', 'sales', 'mixed', 'stock']) {
                const host = page.locator(`[data-case="${name}"]`);
                await host.locator('.app-filter-bar__mobile > .app-button').click();
                const dialog = host.getByRole('dialog'); await dialog.waitFor();
                const controls = await dialog.locator('.app-searchbar > input, .app-input-shell, .ss-trigger, .date-display-input-wrap').evaluateAll(nodes => nodes.map(node => {
                    const box = node.getBoundingClientRect(); return { height: box.height, left: box.left, right: box.right };
                }));
                assert.ok(controls.every(item => item.height === 44 && item.left >= 0 && item.right <= width), `${name} drawer controls at ${width}`);
                await dialog.getByRole('button', { name: 'Close', exact: true }).click();
                report.cases.push({ width, name, state: 'mobile-drawer', controls });
            }
        }
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `filter-alignment-${width}.png`), fullPage: true, timeout: 45000 });
        report.widths.push(width);
    }

    /* Owner decision U071 (19-Sep-2026): removable active-filter chips show
       on computers too. filter-chips.html renders the shared filter bar with
       chips in a page toolbar, with ten long chips, and inside a section
       body. On computers the chips row is visible, sits below the control
       row without moving it, wraps instead of hiding chips off-screen, and
       one click removes one filter. Phones keep one scrolling row. */
    await page.goto(`${base}/test/fixtures/filter-chips.html`);
    await page.getByRole('heading', { name: 'Shared filter chips', exact: true }).waitFor();
    for (const width of [360, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => { await document.fonts.ready; });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Chips page overflow at ${width}`);
        for (const name of ['toolbar', 'many', 'body']) {
            const host = page.locator(`[data-case="${name}"]`);
            const chipsRow = host.locator('.app-filter-bar__chips');
            await chipsRow.waitFor({ state: 'visible' });
            const geometry = await host.evaluate((node, selector) => {
                const row = node.querySelector('.app-filter-bar__chips');
                const style = getComputedStyle(row);
                const rowBox = row.getBoundingClientRect();
                const desktop = node.querySelector('.app-filter-bar__desktop');
                const desktopBox = desktop.getBoundingClientRect();
                const chips = [...row.querySelectorAll('.app-filter-chip')].map((chip) => {
                    const box = chip.getBoundingClientRect();
                    return { label: chip.getAttribute('aria-label'), top: Math.round(box.top), left: box.left, right: box.right, height: box.height };
                });
                const controls = [...desktop.querySelectorAll(selector)].filter((item) => item.checkVisibility()).map((item) => Math.round(item.getBoundingClientRect().top));
                return {
                    display: style.display, flexWrap: style.flexWrap, overflowX: style.overflowX,
                    rowLeft: rowBox.left, rowRight: rowBox.right, rowTop: rowBox.top,
                    desktopVisible: desktop.checkVisibility(), desktopBottom: desktopBox.bottom,
                    scrolls: row.scrollWidth > row.clientWidth,
                    lines: new Set(chips.map((chip) => chip.top)).size,
                    chips, controls,
                };
            }, controlSelector);
            assert.equal(geometry.display, 'flex', `${name} chips row shows at ${width}`);
            assert.ok(geometry.chips.length > 0 && geometry.chips.every((chip) => /^Remove .+ filter$/.test(chip.label)), `${name} chips keep their Remove <label> filter names`);
            assert.ok(geometry.rowLeft >= 0 && geometry.rowRight <= width, `${name} chips row inside the viewport at ${width}`);
            if (width >= 768) {
                assert.equal(geometry.flexWrap, 'wrap', `${name} chips wrap at ${width}`);
                assert.equal(geometry.scrolls, false, `${name} chips never scroll sideways at ${width}`);
                assert.ok(geometry.chips.every((chip) => chip.left >= geometry.rowLeft - 1 && chip.right <= geometry.rowRight + 1), `${name}: no chip hides off-screen at ${width}`);
                assert.equal(geometry.desktopVisible, true);
                assert.ok(geometry.rowTop >= geometry.desktopBottom - 1, `${name} chips sit below the control row at ${width}`);
                assert.ok(geometry.controls.length >= 3 && geometry.controls.every((top) => Math.abs(top - geometry.controls[0]) <= 1) || width < 1280,
                    `${name} controls stay on one row at ${width}: ${JSON.stringify(geometry.controls)}`);
                for (const chip of geometry.chips) assert.equal(await host.getByRole('button', { name: chip.label, exact: true }).isVisible(), true, `${chip.label} visible at ${width}`);
            } else {
                assert.equal(geometry.flexWrap, 'nowrap', `${name} chips stay one row on a phone`);
                assert.equal(geometry.overflowX, 'auto', `${name} chips scroll on a phone`);
                assert.ok(geometry.chips.every((chip) => chip.height >= 44), `${name} chip touch targets at ${width}`);
            }
            if (name === 'many' && width >= 768 && width <= 1440) assert.ok(geometry.lines > 1, `Ten long chips wrap onto more lines at ${width}`);
            const clearAll = host.getByRole('button', { name: 'Clear all', exact: true });
            assert.equal(await clearAll.count(), geometry.chips.length > 1 ? 1 : 0, `${name}: one Clear all only when more than one filter is on`);
            if (width >= 768) {
                assert.equal(await host.locator('.app-filter-bar__desktop').getByRole('button', { name: 'Reset filters', exact: true }).count(), 1, `${name}: the desktop Reset filters button keeps its own name`);
            }
            report.chips.push({ width, name, display: geometry.display, flexWrap: geometry.flexWrap, lines: geometry.lines, chips: geometry.chips.length });
        }
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `filter-chips-${width}.png`), fullPage: true, timeout: 45000 });
    }
    /* One click removes one filter on a computer, then Clear all removes the rest. */
    await page.setViewportSize({ width: 1440, height: 900 });
    const toolbar = page.locator('[data-case="toolbar"]');
    await toolbar.getByRole('button', { name: 'Remove Topic: Diamond grading filter', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="toolbar-left"]')?.textContent === 'Type: Video|Search: Synthetic query');
    assert.equal(await toolbar.locator('.app-filter-chip').count(), 2, 'One chip removed with one click at 1440');
    await toolbar.getByRole('button', { name: 'Clear all', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="toolbar-left"]')?.textContent === '');
    assert.equal(await toolbar.locator('.app-filter-bar__chips').count(), 0, 'Clear all removes the chips row at 1440');
    report.chips.push({ width: 1440, name: 'toolbar', removeOne: 'pass', clearAll: 'pass' });

    assert.equal(report.errors.length, 0); assert.equal(report.requests.length, 0);
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'filter-alignment-failure.png'), fullPage: true, timeout: 45000 }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'filter-alignment-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ widths: report.widths, cases: report.cases.length, chips: report.chips.length, errors: report.errors, requests: report.requests }));
