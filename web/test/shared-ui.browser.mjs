import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { formatPctKnown } from '../src/utils/numberFormat.js';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];
/* The synthetic active filters of the U071 chips fixture (contracts module). */
const FIXTURE_FILTERS_TEST = ['Showroom: Synthetic A', 'Status: Open', 'Month: Sep 2026'];
/* formatPctKnown keeps a real 0% visibly different from missing data. */
assert.equal(formatPctKnown(0), '0.0%');
assert.equal(formatPctKnown(-0), '0.0%');
assert.equal(formatPctKnown('0'), '0.0%');
assert.equal(formatPctKnown(0, 0), '0%');
assert.equal(formatPctKnown(null), 'Not available');
assert.equal(formatPctKnown(undefined), 'Not available');
assert.equal(formatPctKnown(''), 'Not available');
assert.equal(formatPctKnown('not a number'), 'Not available');
assert.equal(formatPctKnown(Number.POSITIVE_INFINITY), 'Not available');
assert.equal(formatPctKnown(87.456), '87.5%');
assert.equal(formatPctKnown('12.5'), '12.5%');
assert.equal(formatPctKnown(0.04), '<0.1%');
assert.equal(formatPctKnown(-0.04), '>-0.1%');
assert.equal(formatPctKnown(-12.25, 2), '-12.25%');
/* A known non-zero value never rounds to 0% or -0%, including at precision 0. */
assert.equal(formatPctKnown(0.3, 0), '<1%');
assert.equal(formatPctKnown(-0.3, 0), '>-1%');
assert.equal(formatPctKnown(-0.5, 0), '>-1%');
assert.equal(formatPctKnown(1.4, 0), '1%');
/* One minus sign: the ASCII hyphen-minus in every negative branch. */
for (const sample of [-0.04, -0.3, -12.25, -87.5]) {
    for (const places of [0, 1, 2]) assert.ok(!formatPctKnown(sample, places).includes('−'), `ASCII minus for ${sample} at ${places}`);
}

/* AppShell must keep ShellMotionConfig around the shell layout: it is the
   app's only framer-motion reduced-motion handling. */
const appShellSource = await fs.readFile(new URL('../src/components/AppShell.jsx', import.meta.url), 'utf8');
assert.match(appShellSource, /<ShellMotionConfig>[\s\S]*<ShellLayout\s*\/>[\s\S]*<\/ShellMotionConfig>/, 'AppShell wraps ShellLayout in ShellMotionConfig');

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const report = { fixtureOnly: true, formatPctKnown: 'pass', viewports: [], failures: [] };
try {
    const context = await browser.newContext();
    const syntheticUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin' };
    await context.addInitScript(user => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, syntheticUser);
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith('/api')) {
            const data = url.pathname.endsWith('/auth/me') ? { user: syntheticUser }
                : { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 }, count: 0 };
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
        }
        if (url.origin !== new URL(base).origin) return route.abort();
        return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', e => report.failures.push(e.message));
    const consoleErrors = [];
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/training`);
        await page.locator('#main-content').waitFor();
        /* AppShell keeps the shell mounted and shows its route skeleton
           ('Loading page') in <main> until the lazy page chunk arrives, so
           measure only once that fallback has gone. */
        await page.locator('#main-content [role="status"]', { hasText: 'Loading page' }).waitFor({ state: 'detached', timeout: 30000 });
        await page.evaluate(() => document.fonts.ready);
        const metrics = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            viewport: innerWidth,
            sidebarColor: getComputedStyle(document.querySelector('.sb')).backgroundColor,
            font: getComputedStyle(document.querySelector('main')).fontFamily,
            mainLandmarks: document.querySelectorAll('main').length,
            h1Count: document.querySelectorAll('h1').length,
            h1Text: document.querySelector('h1')?.textContent?.trim() || '',
        }));
        assert.ok(metrics.scrollWidth <= width, `Body overflow at ${width}`);
        assert.equal(metrics.mainLandmarks, 1, `One main landmark at ${width}`);
        /* /training sets no topbar title, so PageContainer's title is the h1. */
        assert.equal(metrics.h1Count, 1, `Exactly one h1 at ${width}`);
        assert.equal(metrics.h1Text, 'Training & Resources', `The page title is the h1 at ${width}`);
        if (width <= 1024) {
            assert.equal(await page.locator('.sb').evaluate(el => el.inert), true, 'Hidden navigation is inert');
            await page.getByRole('button', { name: 'Open navigation' }).click();
            await page.waitForFunction(() => {
                const rect = document.querySelector('.sb-toggle').getBoundingClientRect();
                return rect.width >= 44 && rect.height >= 44;
            });
            const bounds = await page.getByRole('button', { name: 'Collapse sidebar' }).boundingBox();
            assert.ok(bounds.width >= 44 && bounds.height >= 44, `Sidebar close target at ${width}`);
            assert.equal(await page.locator('.shell-main').evaluate(el => el.inert), true, 'Background is inert');
            await page.getByRole('button', { name: 'Collapse sidebar' }).focus();
            await page.keyboard.press('Shift+Tab');
            assert.equal(await page.locator('.sb').evaluate(el => el.contains(document.activeElement)), true);
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => getComputedStyle(document.querySelector('.sb-scrim')).opacity === '0');
            await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open navigation');
            assert.equal(await page.getByRole('button', { name: 'Open navigation' }).evaluate(el => el === document.activeElement), true, 'Navigation restores opener focus');
        }
        report.viewports.push({ width, ...metrics });
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `shell-${width}.png`), fullPage: true });
    }

    /* A page that uses PageContainer's default element inside the shell has
       exactly one main landmark (PageContainer renders a div, not main). */
    report.pageContainerLandmarks = [];
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/org/activity`);
        await page.locator('#main-content .app-page-container').first().waitFor();
        const landmarks = await page.evaluate(() => ({
            main: document.querySelectorAll('main').length,
            nestedMain: document.querySelectorAll('main main').length,
            container: document.querySelector('#main-content .app-page-container').tagName,
            h1: document.querySelectorAll('h1').length,
        }));
        assert.equal(landmarks.main, 1, `One main landmark on a PageContainer page at ${width}`);
        assert.equal(landmarks.nestedMain, 0);
        assert.equal(landmarks.container, 'DIV', 'PageContainer defaults to a div');
        /* /org/activity sets a topbar title, which is the page's only h1. */
        assert.equal(landmarks.h1, 1, `Exactly one h1 on a PageContainer page at ${width}`);
        report.pageContainerLandmarks.push({ width, ...landmarks });
    }

    await page.goto(`${base}/test/fixtures/shared-ui.html`);
    const save = page.getByRole('button', { name: 'Save changes' });
    await save.waitFor();
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    const before = await save.boundingBox();
    await save.click();
    const after = await save.boundingBox();
    assert.equal(after.width, before.width, 'Busy button width is stable');
    assert.equal(after.height, before.height, 'Busy button height is stable');
    assert.equal(await save.isDisabled(), true);
    const reference = page.getByLabel('Reference', { exact: true });
    assert.match(await reference.getAttribute('aria-describedby'), /external-help/);
    await page.getByRole('button', { name: 'Show validation error' }).click();
    const ids = (await reference.getAttribute('aria-describedby')).split(' ');
    for (const id of ids) assert.equal(await page.locator(`[id="${id}"]`).count(), 1, `Description ${id} exists`);
    assert.equal(await reference.getAttribute('aria-invalid'), 'true');
    const search = page.getByRole('textbox', { name: 'Find fixture' });
    await page.getByRole('button', { name: 'Clear search' }).click();
    assert.equal(await search.inputValue(), '');
    assert.equal(await search.evaluate(el => el === document.activeElement), true, 'Clear keeps search focus');
    await search.dispatchEvent('compositionstart', { data: '' });
    await search.evaluate(el => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'सोना');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'सोना', isComposing: true }));
    });
    assert.equal(await page.getByTestId('committed-search').textContent(), '', 'IME does not dispatch unfinished search');
    await search.dispatchEvent('compositionend', { data: 'सोना' });
    assert.equal(await page.getByTestId('committed-search').textContent(), 'सोना');
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    const opener = page.getByRole('button', { name: 'Open fixture drawer' });
    await opener.click();
    const drawer = page.getByRole('dialog', { name: 'Fixture drawer' });
    await drawer.getByRole('button', { name: 'Close', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.getByRole('button', { name: 'Review fixture action' }).evaluate(el => el === document.activeElement), true);
    await page.getByRole('button', { name: 'Review fixture action' }).click();
    await page.getByRole('alertdialog').waitFor();
    await page.getByRole('button', { name: 'Cancel', exact: true }).focus();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
    assert.equal(await drawer.isVisible(), true, 'Nested Escape preserves parent');
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Review fixture action'));
    const dropdown = drawer.getByRole('combobox', { name: 'Drawer option' });
    await dropdown.click();
    await page.keyboard.press('Escape');
    assert.equal(await drawer.isVisible(), true, 'Dropdown Escape preserves parent');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.drawer').inert);
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Open fixture drawer'));
    const remark = page.getByLabel('Fixture remark', { exact: true });
    const descriptionIds = (await remark.getAttribute('aria-describedby')).split(' ');
    for (const id of descriptionIds) assert.equal(await page.locator(`[id="${id}"]`).count(), 1);
    const shortHeight = (await remark.boundingBox()).height;
    await remark.fill(Array.from({ length: 30 }, (_, index) => `Synthetic remark line ${index}`).join('\n'));
    const grown = await remark.evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight, resize: getComputedStyle(el).resize }));
    assert.ok(grown.height > shortHeight && grown.scroll > grown.height, 'Long textarea grows to a bounded scrollable height');
    assert.equal(grown.resize, 'none');
    await remark.fill('');
    assert.equal((await remark.boundingBox()).height, shortHeight, 'Cleared textarea shrinks back');
    assert.equal(await page.getByTestId('unknown-kpi').locator('.kpi__value').textContent(), 'No data');
    assert.equal(await page.getByTestId('zero-kpi').locator('.kpi__value').textContent(), '0');
    assert.equal(await page.getByTestId('unknown-kpi').locator('.kpi-delta').count(), 1);
    assert.match(await page.getByTestId('unknown-kpi').locator('.kpi-delta').textContent(), /-1.2%/);
    assert.match(await page.getByTestId('zero-kpi').getAttribute('class'), /\bkpi--neutral\b/, 'KpiCard without an accent is neutral');
    const reasonOpener = page.getByRole('button', { name: 'Open reason fixture' });
    await reasonOpener.click();
    const reasonDialog = page.getByRole('alertdialog', { name: 'Reason fixture' });
    const reason = reasonDialog.getByRole('textbox');
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    assert.equal(await reasonDialog.getByRole('button', { name: 'Save reason fixture' }).isDisabled(), true);
    await reason.fill('  Synthetic reason  ');
    await reasonDialog.getByRole('button', { name: 'Save reason fixture' }).click();
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Open reason fixture'));
    assert.equal(await page.getByTestId('saved-reason').textContent(), 'Synthetic reason');
    await reasonOpener.click();
    assert.equal(await reason.inputValue(), '', 'Each reason confirmation starts fresh');
    await page.keyboard.press('Escape');
    /* SearchableSelect answers a key with a React state update, so each key
       waits for the trigger to report the listbox it produced (open, with
       the expected option as aria-activedescendant) before the next key. */
    const waitForHighlight = async (trigger, expected) => {
        const handle = await trigger.elementHandle();
        try {
            await page.waitForFunction(({ el, text }) => {
                const id = el.getAttribute('aria-activedescendant');
                return el.getAttribute('aria-expanded') === 'true' && Boolean(id)
                    && (document.getElementById(id)?.textContent || '').trim().includes(text);
            }, { el: handle, text: expected }, { timeout: 5000 });
        } catch (cause) {
            const state = await handle.evaluate((el) => ({
                expanded: el.getAttribute('aria-expanded'),
                active: el.getAttribute('aria-activedescendant'),
                activeText: document.getElementById(el.getAttribute('aria-activedescendant') || '')?.textContent?.trim() ?? null,
                focused: document.activeElement === el ? 'trigger' : document.activeElement?.tagName,
            }));
            throw new Error(`Listbox did not highlight "${expected}": ${JSON.stringify(state)} (${cause.message})`);
        } finally {
            await handle.dispose();
        }
    };
    const editableTable = page.getByTestId('editable-table');
    await editableTable.getByRole('textbox', { name: 'Editable row reference' }).fill('00987');
    await editableTable.getByRole('checkbox', { name: 'Select Fixture row', exact: true }).check();
    await editableTable.getByRole('button', { name: 'Show fixture detail', exact: true }).click();
    await editableTable.getByRole('textbox', { name: 'Editable row note' }).fill('Draft retained while resizing');
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await editableTable.getByRole('textbox', { name: 'Editable row reference' }).waitFor();
        assert.equal(await page.locator('[id="table-reference"]').count(), 1, 'Editable cell has one DOM owner');
        assert.equal(await page.locator('[id="table-detail-note"]').count(), 1, 'Expanded detail has one DOM owner');
        assert.equal(await editableTable.getByRole('textbox', { name: 'Editable row reference' }).inputValue(), '00987');
        assert.equal(await editableTable.getByRole('textbox', { name: 'Editable row note' }).inputValue(), 'Draft retained while resizing');
        assert.equal(await editableTable.getByRole('checkbox', { name: 'Select Fixture row', exact: true }).isChecked(), true);
        const clipped = page.getByRole('combobox', { name: 'Clipped fixture option' });
        await clipped.click();
        const option = page.getByRole('option', { name: 'Second clipped choice' });
        const box = await option.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `Popup bounds at ${width}`);
        await option.click();
        assert.match(await clipped.textContent(), /Second clipped choice/);
        assert.equal(await clipped.evaluate(el => el === document.activeElement), true, 'Pointer selection restores trigger');
        /* The pointer still rests where 'Second clipped choice' was drawn; a
           reopened listbox would take its hover highlight from it. Park the
           pointer so the keyboard alone drives the highlight below. */
        await page.mouse.move(0, 0);
        await clipped.press('ArrowDown');
        await waitForHighlight(clipped, 'Second clipped choice');
        await clipped.press('ArrowUp');
        await waitForHighlight(clipped, 'First clipped choice');
        await clipped.press('Enter');
        assert.match(await clipped.textContent(), /First clipped choice/);
        await clipped.press('ArrowDown');
        await waitForHighlight(clipped, 'First clipped choice');
        await clipped.press('Escape');
        assert.equal(await clipped.getAttribute('aria-expanded'), 'false');
    }
    report.compactStateHeights = [];
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        const compact = page.getByTestId('compact-table');
        const heights = [];
        for (const action of ['Load compact fixture', 'Empty compact fixture', 'Fail compact fixture']) {
            await compact.getByRole('button', { name: action, exact: true }).click();
            heights.push((await compact.locator('.app-data-table').boundingBox()).height);
        }
        assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `Compact loading/empty/error geometry at ${width}`);
        await compact.getByRole('button', { name: 'Try again', exact: true }).click();
        await compact.getByText('Short observed breakdown', { exact: true }).waitFor();
        const footer = editableTable.locator('.app-pagination');
        const frame = await editableTable.locator('.app-data-table').boundingBox();
        const footerBox = await footer.boundingBox();
        assert.ok(Math.abs((frame.y + frame.height) - (footerBox.y + footerBox.height)) <= 2, 'Pagination remains attached to the bottom of the reserved table frame');
        report.compactStateHeights.push({ width, heights });
    }

    /* U157: AppDataTable summaryRow. Desktop renders one <tfoot> row, compact
       view one summary card after the record cards. It is never a record:
       not in the page rows, the pagination total, selection or expansion. */
    report.summaryRow = [];
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        const summaryTable = page.getByTestId('summary-table');
        await summaryTable.getByText('First summed record', { exact: true }).first().waitFor();
        await page.evaluate(() => new Promise(requestAnimationFrame));
        if (width >= 768) {
            assert.equal(await summaryTable.locator('tbody > tr:not(.app-data-table__expanded-row)').count(), 2, `Summary fixture keeps two body rows at ${width}`);
            const footerRow = summaryTable.locator('tfoot > tr.app-data-table__summary-row');
            assert.equal(await footerRow.count(), 1, `One tfoot summary row at ${width}`);
            assert.equal(await footerRow.locator('th[scope="row"]').innerText(), 'Fixture total · 2 records');
            assert.match(await footerRow.innerText(), /₹10 · 1 unknown/);
            assert.equal(await footerRow.locator('input, button').count(), 0, 'The summary row has no selection or expansion control');
            const look = await footerRow.locator('th').evaluate((el) => {
                const style = getComputedStyle(el);
                return { position: style.position, transform: style.textTransform, background: style.backgroundColor,
                    inset: getComputedStyle(document.documentElement).getPropertyValue('--color-surface-inset').trim() };
            });
            assert.equal(look.position, 'static', 'The summary row is not a sticky header');
            assert.equal(look.transform, 'none', 'The summary label is not an uppercase column header');
            assert.notEqual(look.background, 'rgba(0, 0, 0, 0)', 'The summary row sits on the inset surface');
            const selectAll = summaryTable.getByRole('checkbox', { name: 'Select all eligible records on this page' });
            await selectAll.check();
            assert.equal(await page.getByTestId('summary-selection').innerText(), 's1,s2', 'Select all never selects the summary row');
            await selectAll.uncheck();
        } else {
            assert.equal(await summaryTable.locator('.app-data-table__mobile-record').count(), 2, `Two record cards at ${width}`);
            const card = summaryTable.getByRole('group', { name: 'Fixture total · 2 records' });
            assert.equal(await card.count(), 1, `One summary card at ${width}`);
            assert.match((await card.innerText()).replace(/\s+/g, ' '), /Fixture total · 2 records Amount ₹10 · 1 unknown/);
            assert.equal(await card.locator('input, button').count(), 0, 'The summary card has no selection or expansion control');
            const order = await summaryTable.locator('.app-data-table__mobile').evaluate((el) => [...el.children].map((child) => child.className));
            assert.match(order.at(-1), /app-data-table__mobile-summary/, 'The summary card follows the record cards');
        }
        assert.match((await summaryTable.locator('.app-pagination').innerText()).replace(/\s+/g, ' '), /Records: ?2\b/, 'The pagination total counts records only');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `Summary fixture page overflow at ${width}`);
        report.summaryRow.push(width);
    }

    /* ── W3-06 shared component contracts ─────────────────────────────────
       The page is assembled here from the real shared components, served by
       Vite from the working tree. Only the page wrapper is synthetic: the
       HTML is Vite's own transformed shared-ui.html (so the React refresh
       preamble is present) with its entry swapped for the module below. */
    const viteSource = async (pathname) => {
        const response = await fetch(new URL(pathname, base));
        assert.ok(response.ok, `Vite serves ${pathname}`);
        return response.text();
    };
    /* The cache folder is .vite normally and .vite-qa in fixture mode, because
       vite.config.js moves it there so several agents on one tree do not share
       one optimised cache (CLEANUP-R1-G1-FU4). Either spelling resolves. */
    const depUrl = (source, name) => {
        const match = source.match(new RegExp(`/node_modules/\\.vite(?:-qa)?/deps/${name}\\.js(?:\\?v=[\\w.-]+)?`));
        assert.ok(match, `Resolved the pre-bundled ${name} module`);
        return match[0];
    };
    const fixtureSource = await viteSource('/test/fixtures/shared-ui.jsx');
    const shelfSource = await viteSource('/src/components/shared/BulkActionBar.jsx');
    const contractsHtmlPath = '/test/fixtures/w3-06-contracts.html';
    const contractsModulePath = '/test/fixtures/w3-06-contracts.mjs';
    const sharedHtml = await viteSource('/test/fixtures/shared-ui.html');
    const entryPattern = /<script type="module" src="[^"]*shared-ui\.jsx[^"]*"><\/script>/;
    assert.match(sharedHtml, entryPattern, 'Fixture HTML entry script found');
    const contractsHtml = sharedHtml
        .replace(entryPattern, `<script type="module" src="${contractsModulePath}"></script>`)
        .replace(/<title>[^<]*<\/title>/, '<title>Isolated shared contract verification</title>');
    const contractsModule = `
import React from '${depUrl(fixtureSource, 'react')}';
import ReactDOMClient from '${depUrl(fixtureSource, 'react-dom_client')}';
import { motion, AnimatePresence } from '${depUrl(shelfSource, 'framer-motion')}';
import { FormDrawer } from '/src/components/ui/FormDrawer.jsx';
import { SectionCard } from '/src/components/shared/SectionCard.jsx';
import { KpiCard } from '/src/components/shared/KpiCard.jsx';
import { PageContainer } from '/src/components/shared/PageContainer.jsx';
import { BulkActionBar } from '/src/components/shared/BulkActionBar.jsx';
import { AppDataTable } from '/src/components/shared/AppDataTable.jsx';
import { AppButton } from '/src/components/shared/AppButton.jsx';
import { AppInput } from '/src/components/shared/AppInput.jsx';
import { AppFilterBar } from '/src/components/shared/AppFilterBar.jsx';
import { ShellMotionConfig } from '/src/components/AppShell.jsx';
import { PageHeaderProvider, usePageHeaderSet } from '/src/context/PageHeaderContext.jsx';
import '/src/styles/globals.css';
import '/src/styles/responsive-system.css';
import '/src/components/shared/shared.css';
import '/src/styles/shell.css';

const h = React.createElement;
const { useState, Fragment } = React;
const ACCENTS = ['neutral', 'success', 'warning', 'danger', 'info', 'violet', 'indigo', 'emerald', 'teal', 'blue', 'cyan', 'amber', 'rose', 'not-a-real-accent', 'default'];
const icon = () => h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true' }, h('rect', { width: 16, height: 16, fill: 'currentColor' }));

function DirtyDrawerFixture() {
    const [open, setOpen] = useState(false);
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [closed, setClosed] = useState(0);
    return h('div', { 'data-testid': 'dirty-drawer-fixture' },
        h(AppButton, { onClick: () => setOpen(true) }, 'Open dirty drawer'),
        h('output', { 'data-testid': 'dirty-drawer-closed' }, String(closed)),
        h(FormDrawer, {
            open,
            title: h('span', null, 'Dirty ', h('em', null, 'fixture'), ' drawer'),
            isDirty: note !== '',
            busy,
            onClose: () => { setOpen(false); setNote(''); setClosed((count) => count + 1); },
            footer: ({ requestClose }) => h(Fragment, null,
                h(AppButton, { variant: 'secondary', onClick: requestClose, disabled: busy }, 'Cancel dirty drawer'),
                h(AppButton, { variant: 'secondary', onClick: () => setBusy(true), disabled: busy }, 'Start fixture save'),
                h(AppButton, { onClick: () => { setBusy(false); setNote(''); } }, 'Finish fixture save')),
        }, h(AppInput, { label: 'Dirty drawer note', value: note, onChange: setNote })));
}

function MotionExpandFixture() {
    const [open, setOpen] = useState(false);
    return h(ShellMotionConfig, null, h('div', { 'data-testid': 'motion-fixture' },
        h(AppButton, { variant: 'secondary', onClick: () => setOpen((value) => !value), 'aria-expanded': open }, 'Expand motion fixture'),
        h(AnimatePresence, { initial: false }, open && h(motion.div, {
            key: 'motion-panel',
            'data-testid': 'motion-panel',
            style: { overflow: 'hidden' },
            initial: { height: 0, opacity: 0 },
            animate: { height: 'auto', opacity: 1 },
            exit: { height: 0, opacity: 0 },
            transition: { duration: 0.8 },
        }, Array.from({ length: 6 }, (_, index) => h('p', { key: index }, 'Synthetic expanded line ' + (index + 1)))))));
}

function ShellTitleProbe() {
    usePageHeaderSet({ label: 'Fixture', title: 'Fixture topbar title' });
    return null;
}

/* Inside a shell that has a topbar title, PageContainer's title steps down to
   h2 unless headingLevel overrides it. */
function ShellTitleFixture() {
    return h(PageHeaderProvider, null,
        h(ShellTitleProbe),
        h(PageContainer, { 'data-testid': 'page-container-shell-title', title: 'Body title under a topbar title' }),
        h(PageContainer, { 'data-testid': 'page-container-level-one', headingLevel: 1, title: 'Standalone page title' }));
}

/* Independent section states: each card loads, fails or goes stale on its
   own while its siblings keep their content. */
function SectionStatesFixture() {
    const [retries, setRetries] = useState(0);
    const retry = () => setRetries((count) => count + 1);
    return h('div', { 'data-testid': 'section-states', className: 'app-responsive-grid' },
        h(SectionCard, { id: 'state-loading', title: 'Loading fixture section', sub: 'Synthetic loading', right: h(AppButton, { size: 'sm', variant: 'secondary' }, 'Loading section tool'), loading: true, skeletonRows: 4 },
            h('p', null, 'Hidden until loaded')),
        h(SectionCard, { id: 'state-error', title: h('span', null, icon(), ' Failed fixture section'), right: h(AppButton, { size: 'sm', variant: 'secondary' }, 'Failed section tool'), error: 'Synthetic section could not load.', onRetry: retry },
            h('p', null, 'Hidden while failed')),
        h(SectionCard, { id: 'state-empty', title: 'Empty fixture section', empty: true, emptyTitle: 'No synthetic rows', emptyMessage: 'Nothing matches these synthetic filters.' },
            h('p', null, 'Hidden while empty')),
        h(SectionCard, { id: 'state-stale', title: 'Stale fixture section', backgroundError: 'Synthetic refresh failed', updatedAt: Date.UTC(2026, 8, 14, 4, 30), onRetry: retry },
            h('p', null, 'Stale synthetic content stays visible')),
        h(SectionCard, { id: 'state-loaded', title: 'Loaded sibling section' },
            h('p', null, 'Sibling synthetic content')),
        h('output', { 'data-testid': 'section-retries' }, String(retries)),
        h('span', { 'data-testid': 'probe-danger', style: { color: 'var(--color-danger)', backgroundColor: 'var(--color-danger-soft)' } }, 'Danger probe'),
        h('div', { className: 'kpi-strip' },
            h(KpiCard, { 'data-testid': 'kpi-loading', label: 'Loading fixture KPI', icon: icon(), value: 'Synthetic hidden value', sub: 'Synthetic hidden sub', loading: true }),
            h(KpiCard, { 'data-testid': 'kpi-loaded-sibling', label: 'Loaded fixture KPI', icon: icon(), value: 'Synthetic 42', sub: 'Synthetic loaded sub' })));
}

/* U071 (owner, 19-Sep-2026): the shared filter bar's removable chips show
   at every width. Three synthetic filters; each chip removes its own. */
const FIXTURE_FILTERS = ${JSON.stringify(FIXTURE_FILTERS_TEST)};
function FilterChipsFixture() {
    const [filters, setFilters] = useState(FIXTURE_FILTERS);
    const [query, setQuery] = useState('');
    return h('div', { 'data-testid': 'filter-chips-fixture' },
        h(AppFilterBar, {
            activeFilters: filters.map((label) => ({ key: label, label, onRemove: () => setFilters((list) => list.filter((item) => item !== label)) })),
            onReset: () => setFilters([]),
        }, h(AppInput, { label: 'Filter fixture search', value: query, onChange: setQuery })),
        h('output', { 'data-testid': 'filter-chips-left' }, filters.join('|')));
}

/* U109 / U087: AppButton variant="text" as an inline Retry link inside a
   sentence, and an icon-only AppButton whose empty label must not take the gap. */
function ButtonVariantFixture() {
    const [retries, setRetries] = useState(0);
    return h('div', { 'data-testid': 'button-variants' },
        h('p', { 'data-testid': 'retry-sentence' }, 'Could not load the synthetic list. ',
            h(AppButton, { variant: 'text', size: 'sm', onClick: () => setRetries((count) => count + 1) }, 'Retry'),
            ' or come back later.'),
        h('output', { 'data-testid': 'text-retries' }, String(retries)),
        h(AppButton, { variant: 'secondary', size: 'sm', icon: icon(), 'aria-label': 'Icon only fixture', 'data-testid': 'icon-only' }));
}

function Contracts() {
    const [selection, setSelection] = useState(new Set(['sticky-1']));
    const [exported, setExported] = useState('');
    const wideColumns = Array.from({ length: 12 }, (_, index) => ({
        key: 'c' + index,
        label: 'Synthetic column ' + (index + 1),
        render: (row) => h('strong', { className: 'sticky-fixture-cell', style: { display: 'inline-block', minWidth: '14rem' } }, row.name + ' value ' + (index + 1)),
    }));
    return h('div', { className: 'w3-06-contracts' },
        h('h1', null, 'Isolated shared contract verification'),
        h(PageContainer, { 'data-testid': 'page-container-default', title: 'Contract page title', subtitle: 'Synthetic subtitle only.' },
            h('p', null, 'Synthetic page body.')),
        h(PageContainer, { 'data-testid': 'page-container-level-two', headingLevel: 2, title: 'Explicit second-level title' }),
        h(ShellTitleFixture),
        h(SectionStatesFixture),
        h(FilterChipsFixture),
        h(ButtonVariantFixture),
        h(DirtyDrawerFixture),
        h(SectionCard, { id: 'contract-head', title: h('span', { className: 'tgx-sc-ttl' }, icon(), ' Incentive by head') }, h('p', null, 'Synthetic head breakdown.')),
        h(SectionCard, { id: 'contract-showroom', ariaLabel: 'Incentive by showroom', title: h('span', null, 'By showroom') }, h('p', null, 'Synthetic showroom breakdown.')),
        h(SectionCard, { id: 'contract-text', title: 'Plain text section' }, h('p', null, 'Synthetic text section.')),
        h('div', { className: 'kpi-strip', 'data-testid': 'kpi-accents' }, ACCENTS.map((name) => h(KpiCard, {
            key: name,
            ...(name === 'default' ? {} : { accent: name }),
            icon: icon(),
            label: 'Accent ' + name,
            value: 1,
            'data-testid': 'kpi-' + name,
        }))),
        h(KpiCard, {
            'data-testid': 'kpi-delta-basis',
            label: 'Observed net sale',
            value: 'Synthetic 900',
            deltas: [{ value: 50, label: 'vs last month' }, { value: -5, label: 'vs last year', title: 'Own basis for the yearly pill' }],
            deltaTitle: '50.0% = (900 − 600) ÷ 600 over 2 showrooms observed in both windows',
        }),
        h('div', { 'data-testid': 'bulk-shelf' }, h(BulkActionBar, {
            selected: ['a', 'b'],
            totalAvailable: 5,
            position: 'top',
            onClear: () => setExported('cleared'),
            actions: [
                { key: 'approve', label: 'Approve fixture rows', variant: 'primary', loading: true, onClick: () => setExported('approve') },
                { key: 'reject', label: 'Reject fixture rows', variant: 'danger', disabled: true, onClick: () => setExported('reject') },
                { key: 'export', label: 'Export fixture rows', onClick: (ids) => setExported(ids.join(',')) },
            ],
        })),
        h('output', { 'data-testid': 'bulk-result' }, exported),
        h('div', { 'data-testid': 'sticky-table' }, h(AppDataTable, {
            caption: 'Sticky actions fixture',
            rows: [{ id: 'sticky-1', name: 'Sticky row one' }, { id: 'sticky-2', name: 'Sticky row two' }],
            columns: wideColumns,
            selected: selection,
            onSelectionChange: setSelection,
            stickyActions: true,
            actions: (row) => h(AppButton, { size: 'sm', variant: 'secondary' }, 'Open ' + row.name),
            expandLabel: (row) => row.name,
            renderExpandedRow: (row) => h('span', null, 'Detail for ' + row.name),
            mobileCard: (row) => ({ title: row.name, fields: [{ label: 'Synthetic column 1', value: row.name + ' value 1' }] }),
        })),
        h('div', { 'data-testid': 'role-colours', className: 'app-responsive-grid' },
            h('span', { className: 'app-filter-chip', 'data-testid': 'filter-chip' }, 'Scope chip'),
            h('span', { className: 'entity-active-filters__chip', 'data-testid': 'active-filter-chip' }, h('span', { className: 'entity-active-filters__kind' }, 'Showroom'), ' Synthetic showroom'),
            h('span', { className: 'sales-page__sync-badge is-live', 'data-testid': 'sync-badge' }, 'Updated synthetic time'),
            h('span', { className: 'org-activity-row__icon', 'data-testid': 'activity-icon' }, icon()),
            h('span', { 'data-testid': 'probe-provenance', style: { color: 'var(--color-provenance)', backgroundColor: 'var(--color-provenance-soft)', borderColor: 'var(--color-provenance-border)', borderStyle: 'solid', borderWidth: '1px' } }, 'Provenance probe'),
            h('span', { 'data-testid': 'probe-action', style: { color: 'var(--color-accent-hover)' } }, 'Action probe'),
            h('span', { 'data-testid': 'probe-ink', style: { color: 'var(--color-text-muted)', backgroundColor: 'var(--color-surface-inset)' } }, 'Ink probe')),
        h(MotionExpandFixture));
}

ReactDOMClient.createRoot(document.getElementById('root')).render(h(Contracts));
`;
    await context.route(`${base}${contractsHtmlPath}`, route => route.fulfill({ status: 200, contentType: 'text/html', body: contractsHtml }));
    await context.route(`${base}${contractsModulePath}`, route => route.fulfill({ status: 200, contentType: 'text/javascript', body: contractsModule }));
    const openContracts = async () => {
        await page.goto(`${base}${contractsHtmlPath}`);
        try {
            await page.getByRole('button', { name: 'Open dirty drawer' }).waitFor({ timeout: 30000 });
        } catch (cause) {
            throw new Error(`Contract fixture did not render: ${cause.message}\n${consoleErrors.join('\n')}`);
        }
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    };
    const nextFrames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openContracts();

    /* PageContainer: div by default and never a main. With no topbar title its
       title is the h1; under a topbar title it is an h2; headingLevel wins. */
    await page.waitForFunction(() => document.querySelector('[data-testid="page-container-shell-title"] .app-page-title')?.tagName === 'H2');
    const containers = await page.evaluate(() => ({
        defaultTag: document.querySelector('[data-testid="page-container-default"]').tagName,
        defaultHeading: document.querySelector('[data-testid="page-container-default"] .app-page-title').tagName,
        levelTwoHeading: document.querySelector('[data-testid="page-container-level-two"] .app-page-title').tagName,
        shellTitleHeading: document.querySelector('[data-testid="page-container-shell-title"] .app-page-title').tagName,
        levelOneHeading: document.querySelector('[data-testid="page-container-level-one"] .app-page-title').tagName,
        mainLandmarks: document.querySelectorAll('main').length,
    }));
    assert.deepEqual(containers, { defaultTag: 'DIV', defaultHeading: 'H1', levelTwoHeading: 'H2', shellTitleHeading: 'H2', levelOneHeading: 'H1', mainLandmarks: 0 });

    /* SectionCard and KpiCard independent states at phone and desktop width. */
    report.sectionStates = [];
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await nextFrames();
        const region = (name) => page.getByRole('region', { name, exact: true });
        const loadingCard = region('Loading fixture section');
        const failedCard = region('Failed fixture section');
        const emptyCard = region('Empty fixture section');
        const staleCard = region('Stale fixture section');
        const siblingCard = region('Loaded sibling section');

        /* Loading: header and tools stay, skeleton replaces the body. */
        assert.equal(await loadingCard.locator('.sov-card__title').isVisible(), true, `Loading card keeps its title at ${width}`);
        assert.equal(await loadingCard.getByRole('button', { name: 'Loading section tool', exact: true }).isVisible(), true, `Loading card keeps its tools at ${width}`);
        assert.equal(await loadingCard.getAttribute('aria-busy'), 'true');
        assert.equal(await loadingCard.locator('.sov-card__sk-line').count(), 4, 'skeletonRows placeholder lines');
        assert.equal(await loadingCard.getByText('Hidden until loaded').count(), 0, 'Loading hides stale children');

        /* Error: danger alert with Try again, header still visible. */
        assert.equal(await failedCard.locator('.sov-card__title').isVisible(), true, `Failed card keeps its title at ${width}`);
        assert.equal(await failedCard.getByRole('button', { name: 'Failed section tool', exact: true }).isVisible(), true);
        assert.equal(await failedCard.getAttribute('aria-busy'), null);
        const failure = failedCard.getByRole('alert');
        assert.equal(await failure.isVisible(), true, `Failed card shows an alert at ${width}`);
        assert.match(await failure.textContent(), /Could not load this section/);
        assert.match(await failure.textContent(), /Synthetic section could not load\./);
        assert.equal(await failedCard.getByText('Hidden while failed').count(), 0);
        const retriesBefore = Number(await page.getByTestId('section-retries').textContent());
        await failure.getByRole('button', { name: 'Try again', exact: true }).click();
        assert.equal(Number(await page.getByTestId('section-retries').textContent()), retriesBefore + 1, 'Try again calls onRetry');

        /* Empty: a quiet status, never an alert, and styled unlike the error. */
        const emptyState = emptyCard.getByRole('status');
        assert.match(await emptyState.textContent(), /No synthetic rows/);
        assert.equal(await emptyCard.getByRole('alert').count(), 0, 'Empty is not an alert');
        const tones = await page.evaluate(() => {
            const read = (selector) => { const style = getComputedStyle(document.querySelector(selector)); return { background: style.backgroundColor, border: style.borderTopColor, borderStyle: style.borderTopStyle }; };
            const probe = getComputedStyle(document.querySelector('[data-testid="probe-danger"]'));
            return { error: read('#state-error .sov-card__state--error'), empty: read('#state-empty .sov-card__state--empty'), danger: { color: probe.color, background: probe.backgroundColor } };
        });
        assert.equal(tones.error.border, tones.danger.color, 'Error block uses the danger border');
        assert.equal(tones.error.background, tones.danger.background, 'Error block uses the danger tint');
        assert.notEqual(tones.error.background, tones.empty.background, 'Error and empty backgrounds differ');
        assert.notEqual(tones.error.borderStyle, tones.empty.borderStyle, 'Error and empty borders differ');

        /* Stale: content stays, a status note names the failed refresh time. */
        assert.equal(await staleCard.getByText('Stale synthetic content stays visible').isVisible(), true);
        const staleNote = staleCard.getByRole('status');
        assert.match(await staleNote.textContent(), /Refresh failed · showing data from 10:00 IST/);
        const staleBefore = Number(await page.getByTestId('section-retries').textContent());
        await staleNote.getByRole('button', { name: 'Try again', exact: true }).click();
        assert.equal(Number(await page.getByTestId('section-retries').textContent()), staleBefore + 1, 'Stale Try again calls onRetry');

        /* Siblings are unaffected by a loading or failed neighbour. */
        assert.equal(await siblingCard.getByText('Sibling synthetic content').isVisible(), true, `Sibling content visible at ${width}`);

        /* KpiCard loading keeps label and icon, hides value, sibling KPI intact. */
        const loadingKpi = page.getByTestId('kpi-loading');
        assert.match(await loadingKpi.getAttribute('class'), /\bis-loading\b/);
        assert.equal(await loadingKpi.getAttribute('aria-busy'), 'true');
        assert.equal(await loadingKpi.locator('.kpi__label').textContent(), 'Loading fixture KPI');
        assert.equal(await loadingKpi.locator('.kpi__sk--value').count(), 1);
        assert.equal(await loadingKpi.locator('.kpi__sk--sub').count(), 1);
        assert.equal(await loadingKpi.getByText('Synthetic hidden value').count(), 0, 'Loading KPI does not show a value');
        const kpiHeights = await page.evaluate(() => ['kpi-loading', 'kpi-loaded-sibling'].map(id => document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect().height));
        assert.ok(Math.abs(kpiHeights[0] - kpiHeights[1]) <= 1, `Loading KPI keeps the loaded height at ${width}`);
        assert.equal(await page.getByTestId('kpi-loaded-sibling').locator('.kpi__value').textContent(), 'Synthetic 42');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, `Section states cause no body overflow at ${width}`);
        report.sectionStates.push({ width, tones, kpiHeights, loading: 'pass', error: 'pass', empty: 'pass', stale: 'pass', sibling: 'pass' });
    }

    /* SectionCard: JSX titles are named by their text, never "[object Object]". */
    assert.equal(await page.getByRole('region', { name: 'Incentive by head', exact: true }).count(), 1, 'JSX title names the region');
    assert.equal(await page.getByRole('region', { name: 'Incentive by showroom', exact: true }).count(), 1, 'ariaLabel names the region');
    assert.equal(await page.getByRole('region', { name: 'Plain text section', exact: true }).count(), 1, 'String title names the region');

    /* KpiCard: semantic accents, legacy aliases and delta basis. */
    const accents = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid="kpi-accents"] .kpi')].map(card => [
        card.dataset.testid.replace('kpi-', ''),
        { className: card.className, icon: getComputedStyle(card.querySelector('.kpi__icon')).color, tint: getComputedStyle(card.querySelector('.kpi__icon')).backgroundColor },
    ])));
    const expectedAccent = { neutral: 'neutral', success: 'success', warning: 'warning', danger: 'danger', info: 'info', violet: 'neutral', indigo: 'neutral', emerald: 'success', teal: 'success', blue: 'info', cyan: 'info', amber: 'warning', rose: 'danger', 'not-a-real-accent': 'neutral', default: 'neutral' };
    for (const [name, semantic] of Object.entries(expectedAccent)) {
        assert.match(accents[name].className, new RegExp(`\\bkpi--${semantic}\\b`), `${name} accent resolves to ${semantic}`);
        assert.equal(accents[name].icon, accents[semantic].icon, `${name} icon colour matches ${semantic}`);
        assert.equal(accents[name].tint, accents[semantic].tint, `${name} icon tint matches ${semantic}`);
    }
    assert.equal(new Set(['neutral', 'success', 'warning', 'danger', 'info'].map(name => accents[name].icon)).size, 5, 'Five distinct semantic accent colours');
    const basisPills = page.getByTestId('kpi-delta-basis').locator('.kpi-delta');
    assert.equal(await basisPills.nth(0).getAttribute('title'), '50.0% = (900 − 600) ÷ 600 over 2 showrooms observed in both windows');
    assert.match(await basisPills.nth(0).locator('.sr-only').textContent(), /over 2 showrooms observed in both windows/);
    assert.match(await basisPills.nth(0).textContent(), /\+50\.0% vs last month/);
    assert.equal(await basisPills.nth(1).getAttribute('title'), 'Own basis for the yearly pill', 'A delta title wins over deltaTitle');

    /* BulkActionBar: shared AppButton with loading and disabled states. */
    const shelf = page.getByTestId('bulk-shelf');
    const shelfButtons = await shelf.locator('button').evaluateAll(buttons => buttons.map(button => ({ className: button.className, busy: button.getAttribute('aria-busy'), disabled: button.disabled })));
    assert.equal(shelfButtons.length, 4);
    assert.ok(shelfButtons.every(button => /\bapp-button\b/.test(button.className)), 'Every shelf control is an AppButton');
    assert.equal(await shelf.locator('.bulk-action-bar__btn').count(), 0, 'No raw shelf buttons remain');
    const approve = shelf.getByRole('button', { name: 'Approve fixture rows' });
    assert.equal(await approve.getAttribute('aria-busy'), 'true');
    assert.equal(await approve.isDisabled(), true, 'Loading disables the action');
    assert.equal(await shelf.getByRole('button', { name: 'Reject fixture rows' }).isDisabled(), true);
    await shelf.getByRole('button', { name: 'Export fixture rows' }).click();
    assert.equal(await page.getByTestId('bulk-result').textContent(), 'a,b', 'Actions receive the selected ids');
    await shelf.getByRole('button', { name: 'Clear selection', exact: true }).click();
    assert.equal(await page.getByTestId('bulk-result').textContent(), 'cleared');

    /* FormDrawer dirty guard at desktop and phone width. */
    report.dirtyDrawer = [];
    const closedCount = async () => Number(await page.getByTestId('dirty-drawer-closed').textContent());
    const dirtyOpener = page.getByRole('button', { name: 'Open dirty drawer' });
    for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: 900 });
        const startClosed = await closedCount();
        await dirtyOpener.click();
        const dirtyDrawer = page.getByRole('dialog', { name: 'Dirty fixture drawer', exact: true });
        await dirtyDrawer.waitFor();
        const note = dirtyDrawer.getByLabel('Dirty drawer note', { exact: true });
        await note.fill('Unsaved synthetic note');
        const discardDialog = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });

        await note.press('Escape');
        await discardDialog.waitFor();
        assert.equal(await page.locator('.drawer.is-open').count(), 1, 'Escape on a dirty drawer keeps it open behind the prompt');
        await discardDialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
        await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
        assert.equal(await note.inputValue(), 'Unsaved synthetic note', 'Keep editing retains input');
        await page.waitForFunction(() => Boolean(document.activeElement?.closest('.drawer')));
        assert.equal(await closedCount(), startClosed, 'Keep editing does not close');

        if (width > 520) {
            await page.locator('.drawer-scrim.is-open').click({ position: { x: 8, y: 8 } });
            await discardDialog.waitFor();
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
            assert.equal(await dirtyDrawer.isVisible(), true, 'Escape inside the prompt keeps the drawer');
            assert.equal(await note.inputValue(), 'Unsaved synthetic note');
        }

        await dirtyDrawer.getByRole('button', { name: 'Close', exact: true }).click();
        await discardDialog.waitFor();
        await discardDialog.getByRole('button', { name: 'Discard', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.drawer').inert);
        assert.equal(await closedCount(), startClosed + 1, 'Discard closes the drawer');
        await page.waitForFunction(() => document.activeElement?.textContent?.includes('Open dirty drawer'));

        await dirtyOpener.click();
        await dirtyDrawer.waitFor();
        assert.equal(await note.inputValue(), '', 'Discarded input is gone');
        await note.fill('Saving synthetic note');
        await dirtyDrawer.getByRole('button', { name: 'Start fixture save' }).click();
        await page.keyboard.press('Escape');
        await nextFrames();
        assert.equal(await page.getByRole('alertdialog').count(), 0, 'Busy blocks the discard prompt');
        assert.equal(await page.locator('.drawer.is-open').count(), 1, 'Busy blocks Escape close');
        assert.equal(await dirtyDrawer.getByRole('button', { name: 'Close', exact: true }).isDisabled(), true, 'Busy disables the close button');
        await dirtyDrawer.getByRole('button', { name: 'Finish fixture save' }).click();
        await dirtyDrawer.getByRole('button', { name: 'Cancel dirty drawer' }).click();
        await page.waitForFunction(() => document.querySelector('.drawer').inert);
        assert.equal(await page.getByRole('alertdialog').count(), 0, 'A clean drawer closes without a prompt');
        assert.equal(await closedCount(), startClosed + 2);
        report.dirtyDrawer.push({ width, escapePrompt: 'pass', keepEditing: 'pass', discard: 'pass', busy: 'pass' });
    }

    const nameAudit = await page.evaluate(() => {
        const labels = [...document.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label'));
        const brokenReferences = [...document.querySelectorAll('[aria-labelledby]')]
            .flatMap(el => el.getAttribute('aria-labelledby').split(/\s+/).filter(id => !document.getElementById(id)));
        return { objectNames: labels.filter(label => label.includes('[object Object]')).length, brokenReferences: brokenReferences.length };
    });
    assert.deepEqual(nameAudit, { objectNames: 0, brokenReferences: 0 }, 'No [object Object] names and no dangling label references');

    /* AppDataTable stickyActions and Pearl & Platinum role colours. */
    report.stickyActions = [];
    report.roleColours = [];
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await nextFrames();
        const sticky = page.getByTestId('sticky-table');
        const openButton = sticky.getByRole('button', { name: 'Open Sticky row one', exact: true });
        await openButton.waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, `Contract page body overflow at ${width}`);
        if (width >= 768) {
            const geometry = await sticky.locator('.app-data-table__desktop').evaluate(async el => {
                const measure = () => {
                    const box = el.getBoundingClientRect();
                    const cell = el.querySelector('tbody .app-data-table__actions').getBoundingClientRect();
                    return { left: box.left, right: box.right, cellLeft: cell.left, cellRight: cell.right };
                };
                const start = measure();
                el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) / 2);
                await new Promise(resolve => requestAnimationFrame(resolve));
                const middle = measure();
                el.scrollLeft = 0;
                const cell = el.querySelector('tbody .app-data-table__actions');
                const head = el.querySelector('.app-data-table__actions-head');
                return {
                    overflow: el.scrollWidth > el.clientWidth,
                    start, middle,
                    cellPosition: getComputedStyle(cell).position,
                    headPosition: getComputedStyle(head).position,
                    cellBackground: getComputedStyle(cell).backgroundColor,
                    detailColumns: el.querySelectorAll('.app-data-table__expand-head, .app-data-table__expand-cell').length,
                };
            });
            assert.equal(geometry.overflow, true, `Fixture table scrolls horizontally at ${width}`);
            assert.equal(geometry.cellPosition, 'sticky');
            assert.equal(geometry.headPosition, 'sticky');
            assert.notEqual(geometry.cellBackground, 'rgba(0, 0, 0, 0)', 'Sticky actions sit on an opaque surface');
            assert.equal(geometry.detailColumns, 0, 'The expand toggle joins the sticky actions column');
            for (const sample of [geometry.start, geometry.middle]) {
                assert.ok(sample.cellLeft >= sample.left - 1 && sample.cellRight <= sample.right + 1, `Actions stay inside the scroll viewport at ${width}`);
            }
            await openButton.focus();
            await page.keyboard.press('Tab');
            assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Show Sticky row one', 'Tab moves from Open to the row detail toggle');
            report.stickyActions.push({ width, ...geometry });
        } else {
            assert.equal(await sticky.locator('.app-data-table__desktop').count(), 0);
            assert.equal(await openButton.isVisible(), true, `Mobile card keeps the row action at ${width}`);
            report.stickyActions.push({ width, mobileCard: true });
        }
        if ([360, 1440].includes(width)) {
            const colours = await page.evaluate(() => {
                const style = (selector) => getComputedStyle(document.querySelector(selector));
                return {
                    filterChip: { background: style('[data-testid="filter-chip"]').backgroundColor, border: style('[data-testid="filter-chip"]').borderTopColor },
                    activeFilter: { background: style('[data-testid="active-filter-chip"]').backgroundColor, border: style('[data-testid="active-filter-chip"]').borderTopColor, kind: style('[data-testid="active-filter-chip"] .entity-active-filters__kind').color },
                    syncBadge: { background: style('[data-testid="sync-badge"]').backgroundColor, color: style('[data-testid="sync-badge"]').color },
                    activityIcon: { background: style('[data-testid="activity-icon"]').backgroundColor, color: style('[data-testid="activity-icon"]').color },
                    checkboxAccent: style('[data-testid="sticky-table"] input[type="checkbox"]').accentColor,
                    provenance: { color: style('[data-testid="probe-provenance"]').color, background: style('[data-testid="probe-provenance"]').backgroundColor, border: style('[data-testid="probe-provenance"]').borderTopColor },
                    action: style('[data-testid="probe-action"]').color,
                    ink: { color: style('[data-testid="probe-ink"]').color, background: style('[data-testid="probe-ink"]').backgroundColor },
                };
            });
            assert.deepEqual(colours.filterChip, { background: colours.provenance.background, border: colours.provenance.border }, 'Filter chips use provenance tokens');
            assert.deepEqual(colours.activeFilter, { background: colours.provenance.background, border: colours.provenance.border, kind: colours.provenance.color }, 'Active filter chips use provenance tokens');
            assert.deepEqual(colours.syncBadge, { background: colours.provenance.background, color: colours.provenance.color }, 'As-of badge uses provenance tokens');
            assert.deepEqual(colours.activityIcon, colours.ink, 'Activity icons use the neutral ink chip');
            assert.equal(colours.checkboxAccent, colours.action, 'Selection checkboxes use the gold action colour');
            report.roleColours.push({ width, ...colours });
            await page.screenshot({ path: path.join(output, `shared-ui-contracts-${width}.png`), fullPage: true });
        }
    }

    /* U071: removable filter chips on computers too. At 1440 the chips row is
       visible, wraps instead of scrolling, and one click removes one filter;
       'Clear all' sits beside the desktop 'Reset filters' without sharing its
       name. At 360 the row stays one horizontally scrolling line. */
    report.filterChips = [];
    for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: 900 });
        await openContracts();
        const fixture = page.getByTestId('filter-chips-fixture');
        const chipsRow = fixture.locator('.app-filter-bar__chips');
        await chipsRow.waitFor({ state: 'visible' });
        const removeChip = (label) => fixture.getByRole('button', { name: `Remove ${label} filter`, exact: true });
        for (const label of FIXTURE_FILTERS_TEST) assert.equal(await removeChip(label).isVisible(), true, `${label} chip visible at ${width}`);
        const row = await chipsRow.evaluate((el) => {
            const style = getComputedStyle(el);
            const box = el.getBoundingClientRect();
            const bar = el.closest('.app-filter-bar').getBoundingClientRect();
            return {
                display: style.display, flexWrap: style.flexWrap, overflowX: style.overflowX,
                insideBar: box.left >= bar.left - 1 && box.right <= bar.right + 1,
                chipsInside: el.scrollWidth > el.clientWidth || [...el.querySelectorAll('.app-filter-chip')].every((chip) => {
                    const rect = chip.getBoundingClientRect();
                    return rect.left >= box.left - 1 && rect.right <= box.right + 1;
                }),
            };
        });
        assert.equal(row.display, 'flex', `Chips row shows at ${width}`);
        assert.equal(row.flexWrap, width >= 768 ? 'wrap' : 'nowrap', `Chips row wrapping at ${width}`);
        assert.equal(row.overflowX, width >= 768 ? 'visible' : 'auto', `Chips row scroll at ${width}`);
        assert.equal(row.insideBar, true, `Chips row stays inside the filter bar at ${width}`);
        assert.equal(row.chipsInside, true, `No chip hides off-screen at ${width}`);
        assert.equal(await fixture.getByRole('button', { name: 'Clear all', exact: true }).count(), 1, 'One Clear all button');
        assert.equal(await fixture.getByRole('button', { name: 'Reset filters', exact: true }).count(), width >= 768 ? 1 : 0,
            'Reset filters is the desktop bar button only; it never shares the Clear all name');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, `Filter chips cause no page overflow at ${width}`);
        if (width === 1440) await fixture.screenshot({ path: path.join(output, 'shared-ui-filter-chips-1440.png') });
        await removeChip('Status: Open').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="filter-chips-left"]')?.textContent === 'Showroom: Synthetic A|Month: Sep 2026');
        assert.equal(await removeChip('Status: Open').count(), 0, `One click removes the chip at ${width}`);
        assert.equal(await fixture.locator('.app-filter-chip').count(), 2);
        await fixture.getByRole('button', { name: 'Clear all', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[data-testid="filter-chips-left"]')?.textContent === '');
        assert.equal(await chipsRow.count(), 0, `Clear all removes every chip at ${width}`);
        report.filterChips.push({ width, ...row, removeOne: 'pass', clearAll: 'pass' });
    }

    /* U109: variant="text" is a box-less gold link on every page, not the
       browser's grey button face; U087: an icon-only AppButton centres its
       icon because the empty label span takes no gap. */
    report.buttonVariants = [];
    for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: 900 });
        await nextFrames();
        const variants = await page.evaluate(() => {
            const text = document.querySelector('[data-testid="retry-sentence"] .app-button--text');
            const style = getComputedStyle(text);
            const iconOnly = document.querySelector('[data-testid="icon-only"]');
            const label = iconOnly.querySelector('.app-button__label');
            const button = iconOnly.getBoundingClientRect();
            const glyph = iconOnly.querySelector('.app-button__icon').getBoundingClientRect();
            return {
                text: {
                    background: style.backgroundColor, backgroundImage: style.backgroundImage, borderWidth: style.borderTopWidth,
                    paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, color: style.color, boxShadow: style.boxShadow,
                    textTransform: style.textTransform, height: text.getBoundingClientRect().height,
                },
                action: getComputedStyle(document.querySelector('[data-testid="probe-action"]')).color,
                iconOnly: {
                    labelDisplay: getComputedStyle(label).display, labelEmpty: label.childNodes.length === 0,
                    offsetX: Math.abs((glyph.left + glyph.width / 2) - (button.left + button.width / 2)),
                    offsetY: Math.abs((glyph.top + glyph.height / 2) - (button.top + button.height / 2)),
                },
            };
        });
        assert.equal(variants.text.background, 'rgba(0, 0, 0, 0)', `Text button has no button face at ${width}`);
        assert.equal(variants.text.backgroundImage, 'none');
        assert.equal(variants.text.borderWidth, '0px');
        assert.equal(variants.text.paddingLeft, '0px', `Text button adds no padding inside a sentence at ${width}`);
        assert.equal(variants.text.paddingRight, '0px');
        assert.equal(variants.text.boxShadow, 'none');
        assert.equal(variants.text.color, variants.action, 'Text button uses the gold action colour');
        assert.equal(variants.text.textTransform, 'none', 'No global uppercase for inline links');
        if (width < 768) assert.ok(variants.text.height >= 44, `Text button keeps the phone touch target: ${variants.text.height}`);
        assert.equal(variants.iconOnly.labelEmpty, true);
        assert.equal(variants.iconOnly.labelDisplay, 'none', 'An empty AppButton label is not rendered');
        assert.ok(variants.iconOnly.offsetX <= 1 && variants.iconOnly.offsetY <= 1, `Icon-only AppButton centres its icon at ${width}: ${JSON.stringify(variants.iconOnly)}`);
        const retry = page.getByTestId('button-variants').getByRole('button', { name: 'Retry', exact: true });
        await retry.hover();
        assert.equal(await retry.evaluate((el) => getComputedStyle(el).textDecorationLine), 'underline', 'Text button underlines on hover');
        await retry.click();
        report.buttonVariants.push({ width, ...variants });
    }
    assert.equal(await page.getByTestId('text-retries').textContent(), '2', 'The text button stays an ordinary clickable button');

    /* Reduced motion: without the preference the expand animates; with it,
       the panel is final on the next frame and nothing is animating. */
    const expandMotion = async () => {
        await page.getByRole('button', { name: 'Expand motion fixture' }).click();
        const panel = page.getByTestId('motion-panel');
        await panel.waitFor({ state: 'attached' });
        await nextFrames();
        const early = await panel.evaluate(el => ({
            height: el.getBoundingClientRect().height,
            natural: el.scrollHeight,
            opacity: getComputedStyle(el).opacity,
            panelAnimations: el.getAnimations({ subtree: true }).length,
            documentAnimations: document.getAnimations().map(animation => ({ state: animation.playState, target: animation.effect?.target?.className || animation.effect?.target?.tagName || '' })),
        }));
        await page.waitForTimeout(60);
        const later = await panel.evaluate(el => el.getBoundingClientRect().height);
        return { ...early, later };
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openContracts();
    const animated = await expandMotion();
    assert.ok(animated.height < animated.natural - 1 || Number(animated.opacity) < 1, 'Control: the expand animates without reduced motion');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openContracts();
    const reduced = await expandMotion();
    assert.equal(reduced.panelAnimations, 0, 'No animation on the expanded panel');
    assert.deepEqual(reduced.documentAnimations, [], 'document.getAnimations() is empty after an expand');
    assert.ok(Math.abs(reduced.height - reduced.natural) <= 1, 'Panel reaches its natural height on the next frame');
    assert.equal(reduced.later, reduced.height, 'Panel height is stable');
    assert.equal(reduced.opacity, '1');
    report.reducedMotion = { control: animated, reduced };
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    report.sharedControls = { busyGeometry: 'pass', inputDescriptions: 'pass', searchIme: 'pass', clearFocus: 'pass', nestedDialogs: 'pass', mobileNavFocus: 'pass', boundedTextarea: 'pass', unknownKpi: 'pass', reasonDialog: 'pass', clippedDropdown: 'pass', activeTableTreeAndResizeState: 'pass', dirtyDrawerGuard: 'pass', sectionCardNames: 'pass', sectionStates: 'pass', kpiLoading: 'pass', exactlyOneH1: 'pass', shellMotionWrapperGuard: 'pass', kpiAccents: 'pass', kpiDeltaBasis: 'pass', pageContainerLandmarks: 'pass', bulkActionBarButtons: 'pass', stickyActions: 'pass', roleColours: 'pass', filterChips: 'pass', buttonVariants: 'pass', reducedMotion: 'pass' };
    assert.deepEqual(report.failures, []);
} finally {
    await fs.writeFile(path.join(output, 'shared-ui-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
