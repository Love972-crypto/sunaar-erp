import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

/* W2-09 — Pearl & Platinum runtime tokens.
 * 1. The synthetic fixture renders the real shared components and asserts
 *    computed canvas, border, text, table type, row hover/selection, primary
 *    button, overflow, row-height stability, text/muted contrast and the
 *    body text size pin (owner decision U044: 13px above 720px, 12px on
 *    phones) at every required width (plus a dark-theme contrast pass).
 * 2. The real app shell (synthetic user, every /api call fulfilled locally)
 *    proves the topbar page label uses provenance ice and the active
 *    sidebar item stays gold. No request leaves the local Vite origin. */

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'pearl-tokens-failure.png');
const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];

const PEARL = {
    canvas: 'rgb(247, 247, 245)',
    surface: 'rgb(255, 255, 255)',
    border: 'rgb(227, 229, 232)',
    text: 'rgb(28, 32, 36)',
    muted: 'rgb(101, 108, 117)',
    inset: 'rgb(239, 239, 236)',
    rowHighlight: 'rgb(243, 246, 250)',
    gold: 'rgb(148, 104, 30)',
    danger: 'rgb(166, 50, 41)',
    accentSoft: 'rgb(251, 244, 231)',
    accentBorder: 'rgba(184, 134, 47, 0.34)',
    glassBorder: 'rgba(28, 32, 36, 0.12)',
    provenance: 'rgb(72, 104, 143)',
    provenanceSoft: 'rgb(238, 243, 248)',
    provenanceBorder: 'rgb(211, 223, 235)',
};

const report = {
    fixtureOnly: true,
    package: 'W2-09',
    widths: [],
    fixture: [],
    darkTheme: null,
    shell: [],
    errors: [],
    requests: [],
    writes: [],
};

const parseColor = (value) => {
    const match = String(value).match(/rgba?\(([^)]+)\)/);
    assert.ok(match, `Unsupported colour format: ${value}`);
    const [r, g, b, a = 1] = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r, g, b, a };
};

/* Composite a stack of colours (top first) over an opaque base. */
const composite = (layers) => {
    let result = { r: 255, g: 255, b: 255 };
    for (const layer of [...layers].reverse()) {
        const c = parseColor(layer);
        result = {
            r: c.r * c.a + result.r * (1 - c.a),
            g: c.g * c.a + result.g * (1 - c.a),
            b: c.b * c.a + result.b * (1 - c.a),
        };
    }
    return result;
};

const luminance = ({ r, g, b }) => {
    const channel = (value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrast = (foreground, background) => {
    const [high, low] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
};

/* Returns the element's text colour and the background stack behind it. */
const colourStack = (page, selector) => page.evaluate((sel) => {
    const node = document.querySelector(sel);
    if (!node) return null;
    const layers = [];
    for (let current = node; current; current = current.parentElement) {
        const bg = getComputedStyle(current).backgroundColor;
        if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
            layers.push(bg);
            if (!bg.startsWith('rgba')) break;
        }
    }
    return { color: getComputedStyle(node).color, layers };
}, selector);

const contrastOf = async (page, selector) => {
    const stack = await colourStack(page, selector);
    assert.ok(stack, `${selector} is rendered`);
    const background = composite(stack.layers);
    const text = parseColor(stack.color);
    const foreground = composite([stack.color, `rgb(${background.r}, ${background.g}, ${background.b})`]);
    return { selector, ratio: Number(contrast(text.a < 1 ? foreground : text, background).toFixed(2)) };
};

const style = (page, selector, props) => page.evaluate(({ sel, keys }) => {
    const node = document.querySelector(sel);
    if (!node) return null;
    const computed = getComputedStyle(node);
    return Object.fromEntries(keys.map((key) => [key, computed[key]]));
}, { sel: selector, keys: props });

/* The reduced-motion rules (responsive-system.css, globals.css) still give every
 * element a ~1 ms transition on all properties, so a computed colour read right
 * after a style change (hover, a theme switch, a freshly mounted shell element)
 * can still be the start value. getAnimations() flushes style, starting any
 * pending transitions; resolve only after they have all finished. */
const settleTransitions = (page) => page.evaluate(async () => {
    const transitions = document.getAnimations().filter((animation) => animation instanceof CSSTransition);
    await Promise.all(transitions.map((transition) => transition.finished.catch(() => {})));
    await new Promise(requestAnimationFrame);
});

const remToPx = (value) => {
    const text = String(value).trim();
    if (text.endsWith('rem')) return parseFloat(text) * 16;
    return parseFloat(text);
};

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const syntheticUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin' };
    await context.addInitScript((user) => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, syntheticUser);
    await context.route('**/*', (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(base).origin) {
            report.requests.push(url.origin);
            return route.abort();
        }
        if (url.pathname.startsWith('/api')) {
            /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write is still recorded below. */
            const live = answerLiveEvents(route); if (live) return live;
            if (request.method() !== 'GET') report.writes.push(url.pathname);
            const data = url.pathname.endsWith('/auth/me') ? { user: syntheticUser }
                : { data: [], rows: [], branches: [], items: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 }, count: 0 };
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
        }
        return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.errors.push(error.message));

    /* ---------- Part 1: synthetic fixture with the real shared components ---------- */
    await page.goto(`${base}/test/fixtures/pearl-tokens.html`);
    await page.getByRole('heading', { name: 'Pearl and Platinum tokens', exact: true }).waitFor();

    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
        await page.mouse.move(0, 0);
        const record = { width, checks: {}, contrast: [] };

        const body = await style(page, 'body', ['backgroundColor', 'color', 'fontSize']);
        assert.equal(body.backgroundColor, PEARL.canvas, `${width}: body/canvas background is pearl`);
        assert.equal(body.color, PEARL.text, `${width}: body text is charcoal ink`);
        /* Owner decision U044 (19-Sep-2026): body text 13px above 720px, 12px on phones. */
        const expectedBody = width > 720 ? 13 : 12;
        assert.equal(parseFloat(body.fontSize), expectedBody, `${width}: body text is ${expectedBody}px (U044), got ${body.fontSize}`);
        record.checks.bodyFontSize = body.fontSize;

        const card = await style(page, '.sov-card', ['borderTopColor', 'borderTopLeftRadius', 'boxShadow', 'backgroundColor']);
        const kpi = await style(page, '[data-testid="kpi"]', ['borderTopColor', 'boxShadow', 'backgroundColor']);
        const radiusToken = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--r-card'));
        assert.equal(card.borderTopColor, PEARL.border, `${width}: SectionCard border is platinum`);
        assert.equal(card.backgroundColor, PEARL.surface, `${width}: SectionCard surface`);
        assert.equal(parseFloat(card.borderTopLeftRadius), remToPx(radiusToken), `${width}: SectionCard radius uses --r-card (${radiusToken})`);
        assert.equal(card.boxShadow, kpi.boxShadow, `${width}: SectionCard uses the shared --elevation-1 shadow`);
        assert.equal(kpi.borderTopColor, PEARL.border, `${width}: KpiCard border is platinum`);
        assert.equal((await style(page, '.sov-card__title', ['color'])).color, PEARL.text, `${width}: SectionCard title text`);
        assert.equal((await style(page, '.sov-card__sub', ['color'])).color, PEARL.muted, `${width}: SectionCard sub text`);
        assert.equal((await style(page, '.sov-card__chev', ['color'])).color, PEARL.muted, `${width}: SectionCard chevron`);

        const icon = await style(page, '[data-testid="kpi"] .kpi__icon', ['backgroundColor', 'color']);
        assert.equal(icon.backgroundColor, PEARL.inset, `${width}: KpiCard neutral icon chip fill is platinum`);
        assert.equal(icon.color, PEARL.muted, `${width}: KpiCard neutral icon chip ink is platinum`);

        const primary = await style(page, '[data-testid="buttons"] .app-button--primary', ['backgroundColor', 'color']);
        assert.equal(primary.backgroundColor, PEARL.gold, `${width}: primary button is gold #94681e`);
        assert.equal(primary.color, PEARL.surface, `${width}: primary button label is inverse`);
        assert.equal((await style(page, '[data-testid="buttons"] .app-button--secondary', ['borderTopColor'])).borderTopColor, PEARL.border, `${width}: secondary button border`);
        assert.equal((await style(page, '[data-testid="buttons"] .app-button--ghost', ['backgroundColor'])).backgroundColor, 'rgba(0, 0, 0, 0)', `${width}: ghost button stays transparent`);
        assert.equal((await style(page, '[data-testid="buttons"] .app-button--danger', ['backgroundColor'])).backgroundColor, PEARL.danger, `${width}: danger button keeps semantic red`);
        assert.equal((await style(page, '[data-testid="controls"] .app-input-shell', ['borderTopColor'])).borderTopColor, PEARL.border, `${width}: AppInput border`);
        assert.equal((await style(page, '[data-testid="controls"] .ss-trigger', ['borderTopColor', 'color'])).borderTopColor, PEARL.border, `${width}: AppDropdown trigger border`);
        assert.equal(await page.locator('[data-testid="chips"] .entity-active-filters__chip').count(), 2, `${width}: chips render`);
        assert.equal((await style(page, '[data-testid="chips"] .entity-active-filters__chip', ['color'])).color, PEARL.text, `${width}: chip text`);
        const pager = await style(page, '[data-testid="pagination"] .app-pagination', ['borderTopColor']);
        assert.equal(pager.borderTopColor, PEARL.glassBorder, `${width}: AppPagination border re-based to charcoal glass`);
        assert.equal((await style(page, '[data-testid="pagination"] .app-pagination__summary', ['color'])).color, PEARL.muted, `${width}: pagination summary muted text`);

        const tableFrame = await style(page, '[data-testid="table"] .app-data-table', ['borderTopColor', 'backgroundColor']);
        assert.equal(tableFrame.borderTopColor, PEARL.border, `${width}: AppDataTable border is platinum`);
        assert.equal(tableFrame.backgroundColor, PEARL.surface, `${width}: AppDataTable surface`);

        if (width >= 768) {
            /* AppDataTable type is now a FLAT 13px cell / 11px header at every
               width: responsive-system.css sets --fs-table-cell-compact
               0.8125rem and --fs-table-header-compact 0.6875rem at :root and
               the phone block restates the 13px, per owner decisions OQ-18 /
               U044 / D-tokens-17 / D-Main-Dashboard-mobile-39-10. The old
               width > 1024 step down to 12.5/10.5 came from the pre-14-Sep
               0.72rem/0.608rem scale and no longer describes the design. */
            const expectedCell = 13;
            const expectedHeader = 11;
            const cell = await style(page, '[data-testid="table"] tbody td:nth-child(2)', ['fontSize', 'color']);
            const header = await style(page, '[data-testid="table"] thead th:nth-child(2)', ['fontSize', 'color', 'textTransform', 'letterSpacing']);
            const numeric = await style(page, '[data-testid="table"] tbody td.is-number', ['fontVariantNumeric', 'textAlign']);
            assert.equal(parseFloat(cell.fontSize), expectedCell, `${width}: table cell ${cell.fontSize}`);
            assert.equal(parseFloat(header.fontSize), expectedHeader, `${width}: table header ${header.fontSize}`);
            assert.equal(header.textTransform, 'uppercase', `${width}: table header uppercase`);
            assert.ok(Math.abs(parseFloat(header.letterSpacing) - 0.05 * expectedHeader) < 0.01, `${width}: header tracking 0.05em (${header.letterSpacing})`);
            assert.equal(cell.color, PEARL.text, `${width}: cell text`);
            assert.equal(header.color, PEARL.muted, `${width}: header muted text`);
            assert.match(numeric.fontVariantNumeric, /tabular-nums/, `${width}: numeric cells keep tabular numerals`);
            assert.equal(numeric.textAlign, 'right', `${width}: numeric cells stay right aligned`);

            const selectedRow = page.locator('[data-testid="table"] tbody tr.is-selected');
            assert.equal(await selectedRow.count(), 1, `${width}: one selected row`);
            assert.equal(await selectedRow.evaluate((row) => getComputedStyle(row).backgroundColor), PEARL.rowHighlight, `${width}: selected row uses --color-row-selected`);

            const rowHeights = () => page.locator('[data-testid="table"] tbody tr').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
            const borderWidths = () => page.locator('[data-testid="table"] tbody tr:nth-child(2) td').evaluateAll((cells) => cells.map((node) => getComputedStyle(node).borderBottomWidth));
            const beforeHeights = await rowHeights();
            const beforeBorders = await borderWidths();
            const hoverTarget = page.locator('[data-testid="table"] tbody tr:nth-child(2) td:nth-child(2)');
            await hoverTarget.scrollIntoViewIfNeeded();
            await hoverTarget.hover();
            const hoveredRow = page.locator('[data-testid="table"] tbody tr:nth-child(2)');
            await page.waitForFunction(() => document.querySelector('[data-testid="table"] tbody tr:nth-child(2)')?.matches(':hover'));
            await settleTransitions(page);
            assert.equal(await hoveredRow.evaluate((row) => getComputedStyle(row).backgroundColor), PEARL.rowHighlight, `${width}: hovered row uses --color-row-hover`);
            const afterHeights = await rowHeights();
            assert.deepEqual(afterHeights, beforeHeights, `${width}: row heights stable on hover`);
            assert.deepEqual(await borderWidths(), beforeBorders, `${width}: no border-width change on hover`);
            record.contrast.push(await contrastOf(page, '[data-testid="table"] tbody tr:nth-child(2) td:nth-child(2)'));
            await page.mouse.move(0, 0);
            record.contrast.push(await contrastOf(page, '[data-testid="table"] tbody td:nth-child(2)'));
            record.contrast.push(await contrastOf(page, '[data-testid="table"] thead th:nth-child(2)'));
            record.checks.table = { cell: cell.fontSize, header: header.fontSize, letterSpacing: header.letterSpacing, rowHeights: beforeHeights };
        } else {
            assert.equal(await page.locator('[data-testid="table"] .app-data-table__table').count(), 0, `${width}: table branch hidden on mobile`);
            const card = await style(page, '[data-testid="table"] .mobile-data-card.is-selected', ['backgroundColor', 'borderTopColor']);
            assert.ok(card, `${width}: selected mobile record renders`);
            assert.equal(card.backgroundColor, PEARL.rowHighlight, `${width}: selected mobile record uses --color-row-selected`);
            assert.equal(card.borderTopColor, PEARL.provenanceBorder, `${width}: selected mobile record border uses provenance`);
            record.checks.mobileSelected = card;
        }

        record.contrast.push(await contrastOf(page, 'h1'));
        record.contrast.push(await contrastOf(page, '[data-testid="kpi"] .kpi__label'));
        record.contrast.push(await contrastOf(page, '.sov-card__sub'));
        record.contrast.push(await contrastOf(page, '[data-testid="pagination"] .app-pagination__summary'));
        for (const item of record.contrast) {
            assert.ok(item.ratio >= 4.5, `${width}: ${item.selector} contrast ${item.ratio} >= 4.5`);
        }

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert.equal(overflow, false, `${width}: no horizontal body overflow`);
        record.checks.overflow = false;

        await page.screenshot({ path: path.join(output, `pearl-tokens-${width}.png`), fullPage: true, timeout: 45000 });
        report.fixture.push(record);
        report.widths.push(width);
    }

    /* Dark theme: neutral charcoal keeps text and muted text >= 4.5:1 on surface. */
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await settleTransitions(page);
    const darkSurface = await style(page, '[data-testid="table"] .app-data-table', ['backgroundColor']);
    assert.equal(darkSurface.backgroundColor, 'rgb(22, 25, 28)', 'Dark surface is neutral charcoal');
    const darkBody = await style(page, 'body', ['backgroundColor']);
    assert.equal(darkBody.backgroundColor, 'rgb(15, 17, 19)', 'Dark canvas is neutral charcoal');
    const darkContrast = [
        await contrastOf(page, '[data-testid="table"] tbody td:nth-child(2)'),
        await contrastOf(page, '[data-testid="table"] thead th:nth-child(2)'),
        await contrastOf(page, '[data-testid="kpi"] .kpi__label'),
        await contrastOf(page, '.sov-card__sub'),
    ];
    for (const item of darkContrast) assert.ok(item.ratio >= 4.5, `dark: ${item.selector} contrast ${item.ratio} >= 4.5`);
    assert.equal(await page.locator('[data-testid="table"] tbody tr.is-selected').evaluate((row) => getComputedStyle(row).backgroundColor), 'rgba(157, 182, 214, 0.08)', 'Dark selected row uses the dark ice token');
    report.darkTheme = { surface: darkSurface.backgroundColor, canvas: darkBody.backgroundColor, contrast: darkContrast };
    await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));

    /* ---------- Part 2: real app shell ---------- */
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/org/branches`);
        await page.locator('#main-content').waitFor();
        await page.locator('.shell-topbar').waitFor();
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
        await settleTransitions(page);
        const shellRecord = { width };
        assert.equal((await style(page, '.shell', ['backgroundColor'])).backgroundColor, PEARL.canvas, `${width}: shell canvas`);
        assert.equal((await style(page, '.shell-topbar', ['borderBottomColor'])).borderBottomColor, PEARL.border, `${width}: topbar border`);
        const signout = await style(page, '.topbar-signout', ['borderTopColor', 'backgroundColor']);
        assert.equal(signout.borderTopColor, PEARL.border, `${width}: sign-out border`);
        assert.equal(signout.backgroundColor, PEARL.surface, `${width}: sign-out surface`);
        if (width > 480) {
            const label = page.locator('.topbar-page-label');
            await label.waitFor();
            /* The label mounts after the page sets its header, and starts its own
             * all-property transition from the unstyled ink colour. */
            await settleTransitions(page);
            assert.equal((await label.textContent()).trim(), 'Organisation');
            const labelStyle = await style(page, '.topbar-page-label', ['color', 'backgroundColor', 'borderTopColor']);
            assert.equal(labelStyle.color, PEARL.provenance, `${width}: topbar page label text is provenance ice`);
            assert.equal(labelStyle.backgroundColor, PEARL.provenanceSoft, `${width}: topbar page label fill is provenance ice`);
            assert.equal(labelStyle.borderTopColor, PEARL.provenanceBorder, `${width}: topbar page label border is provenance ice`);
            shellRecord.label = labelStyle;
            const labelContrast = await contrastOf(page, '.topbar-page-label');
            assert.ok(labelContrast.ratio >= 4.5, `${width}: page label contrast ${labelContrast.ratio}`);
            shellRecord.labelContrast = labelContrast.ratio;
        }
        if (await page.locator('.role-chip').isVisible()) {
            assert.equal((await style(page, '.role-chip', ['borderTopColor'])).borderTopColor, PEARL.border, `${width}: role chip border`);
            shellRecord.roleChip = true;
        }
        if (width > 1024) {
            const active = page.locator('.sb .sb-link.is-active, .sb .sb-sublink.is-active').first();
            await active.waitFor();
            const activeStyle = await active.evaluate((node) => {
                const computed = getComputedStyle(node);
                return { backgroundColor: computed.backgroundColor, borderTopColor: computed.borderTopColor, color: computed.color };
            });
            assert.equal(activeStyle.backgroundColor, PEARL.accentSoft, `${width}: active sidebar item stays gold`);
            assert.equal(activeStyle.borderTopColor, PEARL.accentBorder, `${width}: active sidebar item border stays gold`);
            assert.equal(activeStyle.color, PEARL.text, `${width}: active sidebar item text`);
            assert.equal((await style(page, '.sb-user', ['backgroundColor'])).backgroundColor, PEARL.inset, `${width}: sidebar user surface is platinum`);
            assert.equal((await style(page, '.sb', ['borderRightColor'])).borderRightColor, PEARL.border, `${width}: sidebar border is platinum`);
            shellRecord.activeNav = activeStyle;
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert.equal(overflow, false, `${width}: no horizontal body overflow in the shell`);
        report.shell.push(shellRecord);
    }

    assert.deepEqual(report.errors, [], 'No page errors');
    assert.deepEqual(report.requests, [], 'No off-origin requests');
    assert.deepEqual(report.writes, [], 'No write requests');
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'pearl-tokens-failure.png'), fullPage: true, timeout: 45000 }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'pearl-tokens-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    await browser.close();
}
console.log(JSON.stringify({ widths: report.widths, shell: report.shell.map((item) => item.width), dark: Boolean(report.darkTheme), errors: report.errors }));
