/* Owner round, group OBG1-styles — the rendered twin of
 * web/test/owner-round-styles.test.mjs.
 *
 * The source test proves the DECLARATION; this one proves the PAINT — what a
 * real engine computes once every competing sheet is in the cascade. It is a
 * stylesheet harness, not a page render: no Vite, no server, no /api call and
 * no network of any kind (about:blank plus an inline <style>), so it can reach
 * neither a backend nor a database. Every value is read back from the live
 * stylesheet through the elements themselves; nothing is hard-coded but the
 * literal the owner retired and the WCAG threshold.
 *
 * What it measures, each an owner decision in
 * docs/implementation/OWNER_DECISIONS_2026-09-14.md:
 *   OB-01  batch 10, CLEANUP-R1-G1-FU5 — the ledger day-movement label computes
 *          --space-1 / --space-2, not .sov-entity's wider gap, and it does so
 *          with daily-ledger.css loaded BEFORE sales-overview.css, the order
 *          that would lose without the page scope.
 *   OB-04  batch 10, DESIGN-R1-G5-FU8 — a standalone text button has side
 *          padding; the same button inside a sentence, an alert and the
 *          AppInput affix computes 0, at 1440 and at 390.
 *   OB-07  batch 10, DESIGN-R3-G2-FU6 — the shared date control computes
 *          --color-surface-muted on a .sales-page and off it alike, in light
 *          and in dark, and its focus ring still paints.
 *   OB-08  batch 10, DESIGN-R3-G2-FU6 — .pill-danger and .pill-info compute
 *          the semantic pairs, follow the dark theme, are not the retired
 *          literals, and clear WCAG AA for their text size.
 *   OB-09  batch 10, DESIGN-R4-G4-FU1 — the /stock/norms product and branch
 *          pickers paint a scrim at 390px as well as in the 721-767px band,
 *          while an unscoped .ss dropdown still paints none.
 *   OB-27  batch 13, CLEANUP-R2-G7-FU5 — seven focus rings that shared.css
 *          alone owns compute --color-focus and never the --gold alias, and
 *          the grouped sales-card rule that had to be split leaves the accent
 *          border identical on the focused and the hovered card.
 *
 *   SUNAAR_QA_NODE_MODULES=<folder with playwright> node web/test/owner-round-styles.browser.mjs
 * It also runs under `npm run test:browser` (web/) with the other fixtures.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES
    ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright')
    : 'playwright');
const WEB = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(WEB, '..', 'src');
const output = evidenceDir();
clearStaleFailure(output, 'owner-round-styles-failure.png');

/* main.jsx's order, with two deliberate changes.
 *   theme.css is @import-ed by globals.css, which does not resolve inside an
 *   inline <style>, so it is injected by hand first.
 *   daily-ledger.css is put BEFORE sales-overview.css on purpose. In the app
 *   it is a route chunk and normally lands last; loading it first is the
 *   ADVERSE order for OB-01, where only the page scope can win. */
const SHEETS = [
    'styles/theme.css',
    'styles/daily-ledger.css',
    'styles/globals.css',
    'styles/responsive-system.css',
    'components/shared/shared.css',
    'styles/shell.css',
    'styles/sales-overview.css',
];

/* One page carrying every element the six items touch. The markup mirrors what
   the components render: DailyLedgerDashboard.jsx's label span, AppButton's
   variant="text", DateDisplayField's wrap, the .pill classes, StockNorms'
   phone pickers and the focusable shared controls. */
const HARNESS = `
<div class="page stx daily-ledger-page">
  <div class="ledger-flows">
    <div class="sov-tr ledger-flow ledger-flow--in" role="row">
      <span class="sov-entity ledger-flow__label" id="ledger-label" role="cell">
        <span class="sov-entity__name">Inward</span>
      </span>
    </div>
  </div>
  <span class="sov-entity" id="plain-entity"><span class="sov-entity__name">Plain</span></span>
</div>

<div id="text-buttons">
  <button type="button" class="app-button app-button--text" id="text-standalone"><span class="app-button__label">Refresh allowance</span></button>
  <p id="sentence">Could not load the synthetic list.
    <button type="button" class="app-button app-button--text" id="text-in-sentence"><span class="app-button__label">Retry</span></button>
  </p>
  <div role="alert" class="customer360-note">Eligible figures could not load.
    <button type="button" class="app-button app-button--text" id="text-in-alert"><span class="app-button__label">Retry</span></button>
  </div>
  <small class="app-field__hint">Entered by hand.
    <button type="button" class="app-button app-button--text" id="text-in-hint"><span class="app-button__label">Use the time now</span></button>
  </small>
  <span class="app-input__affix app-input__affix--end">
    <button type="button" class="app-button app-button--text" id="text-in-affix"><span class="app-button__label">&times;</span></button>
  </span>
</div>

<div class="date-field date-display-field" id="date-plain">
  <div class="date-display-input-wrap" id="date-wrap-plain" role="button" tabindex="0"><span class="date-display-value">2 Sep 2026</span></div>
</div>
<div class="page sales-page">
  <div class="date-field date-display-field" id="date-sales">
    <div class="date-display-input-wrap" id="date-wrap-sales" role="button" tabindex="0"><span class="date-display-value">2 Sep 2026</span></div>
  </div>
  <button type="button" class="sales-daily-row__head" id="daily-head">2 Sep 2026</button>
  <button type="button" class="sales-trend-toggle" id="trend-toggle">Months</button>
  <article class="sales-breakdown-card is-clickable" id="breakdown-card" tabindex="0"></article>
  <article class="sales-showroom-card" id="showroom-card"></article>
</div>
<article class="org-metric-card" id="org-metric" tabindex="0"></article>
<a class="org-dashboard-link" id="org-link" href="#org">Admins</a>
<div class="entity-card"><div class="entity-card__head" id="entity-head" tabindex="0">CHK</div></div>

<span class="pill pill-danger" id="pill-danger">Do not contact</span>
<span class="pill pill-info" id="pill-info">Pending</span>

<div class="stock-matrix-page" id="norms-page">
  <div class="mobile-product-picker">
    <div class="ss is-open" id="product-picker"><button type="button" class="ss-btn">All products</button></div>
  </div>
  <div class="mobile-branch-switch">
    <div class="ss is-open" id="branch-picker"><button type="button" class="ss-btn">N18</button></div>
  </div>
</div>
<div class="ss is-open" id="plain-picker"><button type="button" class="ss-btn">Unscoped</button></div>
<div class="drawer-scrim is-open" id="drawer-scrim"></div>

<nav class="app-pagination"><button type="button" class="app-pagination__btn" id="pager-btn">Next</button></nav>
<button type="button" class="entity-filter-chip" id="filter-chip">Showroom: CHK</button>

<span id="probe"></span>
`;

/* The pre-Pearl literals OB-08 retired, written channel-wise so the assertion
   holds whatever notation the engine serialises to. */
const RETIRED_PILL_INK = [{ r: 139, g: 40, b: 32 }, { r: 31, g: 76, b: 181 }];

const report = {
    fixture: 'owner-round-styles',
    items: ['OB-01', 'OB-04', 'OB-07', 'OB-08', 'OB-09', 'OB-27'],
    fixtureOnly: true,
    network: 'none',
    checks: [],
    pageErrors: [],
};

/** '#rrggbb' | 'rgb(a,b,c[,d])' | 'color(srgb …)' -> {r,g,b,a}. */
const parseColor = (value) => {
    const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(value);
    if (srgb) {
        return {
            r: Math.round(Number(srgb[1]) * 255),
            g: Math.round(Number(srgb[2]) * 255),
            b: Math.round(Number(srgb[3]) * 255),
            a: srgb[4] === undefined ? 1 : Number(srgb[4]),
        };
    }
    const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.%]+))?\s*\)$/.exec(value);
    if (rgb) {
        const alpha = rgb[4] === undefined ? 1
            : rgb[4].endsWith('%') ? Number(rgb[4].slice(0, -1)) / 100 : Number(rgb[4]);
        return { r: Math.round(Number(rgb[1])), g: Math.round(Number(rgb[2])), b: Math.round(Number(rgb[3])), a: alpha };
    }
    const hex = /^#([0-9a-f]{6})$/i.exec(value);
    if (hex) {
        const n = parseInt(hex[1], 16);
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
    }
    throw new Error(`cannot parse colour ${JSON.stringify(value)}`);
};
const near = (a, b, tolerance = 2) => Math.abs(a - b) <= tolerance;
const sameRgb = (a, b, tolerance = 2) => ['r', 'g', 'b'].every((c) => near(a[c], b[c], tolerance));
/** WCAG relative luminance and contrast ratio, for the pill check. */
const luminance = ({ r, g, b }) => {
    const channel = (value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};
const contrast = (fg, bg) => {
    const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
    return (hi + 0.05) / (lo + 0.05);
};
/** A soft token may be translucent; flatten it on the page canvas first. */
const over = (top, bottom) => ({
    r: Math.round(top.r * top.a + bottom.r * (1 - top.a)),
    g: Math.round(top.g * top.a + bottom.g * (1 - top.a)),
    b: Math.round(top.b * top.a + bottom.b * (1 - top.a)),
    a: 1,
});

const run = async () => {
    const styles = [];
    for (const sheet of SHEETS) {
        const css = await fs.readFile(path.join(SRC, sheet), 'utf8');
        styles.push(css.replace(/@import[^;]*;/g, ''));
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${styles.join('\n')}</style></head><body>${HARNESS}</body></html>`;
    /* The installed system Chrome, as every other fixture here uses. */
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    let page;
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        /* Belt and braces: the harness needs no network at all. */
        await context.route('**/*', (route) => route.abort());
        page = await context.newPage();
        page.on('pageerror', (error) => report.pageErrors.push(String(error)));
        await page.setContent(html, { waitUntil: 'domcontentloaded' });

        const own = (id, property) => page.$eval(`#${id}`, (node, p) => getComputedStyle(node).getPropertyValue(p), property);
        const pseudo = (id, property) => page.$eval(`#${id}`, (node, p) => getComputedStyle(node, '::before').getPropertyValue(p), property);
        const token = (name) => page.$eval('#probe', (node, p) => {
            node.style.color = `var(${p})`;
            return getComputedStyle(node).color;
        }, name);
        const focused = (id, property) => page.$eval(`#${id}`, (node, p) => {
            node.focus();
            /* :focus-visible needs a keyboard-ish focus; forcing the state is
               what Playwright's CDP does for us below, so read after focus. */
            return getComputedStyle(node).getPropertyValue(p);
        }, property);

        /* ── OB-01: the ledger label gap ─────────────────────────────────── */
        const space1 = await own('probe', 'padding-top').then(() => page.$eval('#probe', (node) => {
            node.style.paddingTop = 'var(--space-1)';
            node.style.paddingBottom = 'var(--space-2)';
            const style = getComputedStyle(node);
            return { space1: style.paddingTop, space2: style.paddingBottom };
        }));
        const ledgerGap = { row: await own('ledger-label', 'row-gap'), column: await own('ledger-label', 'column-gap') };
        const plainEntityGap = await own('plain-entity', 'column-gap');
        assert.equal(ledgerGap.row, space1.space1, `the ledger label row gap is --space-1 (${ledgerGap.row})`);
        assert.equal(ledgerGap.column, space1.space2, `the ledger label column gap is --space-2 (${ledgerGap.column})`);
        assert.notEqual(ledgerGap.column, plainEntityGap,
            `it is NOT the .sov-entity gap (${plainEntityGap}), which is the whole point of the page scope`);
        report.checks.push({
            item: 'OB-01', sheetOrder: 'daily-ledger.css BEFORE sales-overview.css (adverse)',
            ledgerGap, sovEntityGap: plainEntityGap, space1: space1.space1, space2: space1.space2,
        });

        /* ── OB-04: text-button padding, standalone vs inline ────────────── */
        for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: 1000 });
            await page.waitForTimeout(40);
            const padding = {};
            for (const id of ['text-standalone', 'text-in-sentence', 'text-in-alert', 'text-in-hint', 'text-in-affix']) {
                padding[id] = { left: await own(id, 'padding-left'), right: await own(id, 'padding-right') };
            }
            const standalone = Number.parseFloat(padding['text-standalone'].left);
            assert.ok(standalone > 0, `${width}px: a standalone text button has side padding (${padding['text-standalone'].left})`);
            assert.equal(padding['text-standalone'].left, padding['text-standalone'].right, `${width}px: it is symmetric`);
            for (const id of ['text-in-sentence', 'text-in-alert', 'text-in-hint', 'text-in-affix']) {
                assert.equal(padding[id].left, '0px', `${width}px: ${id} keeps today's spacing`);
                assert.equal(padding[id].right, '0px', `${width}px: ${id} keeps today's spacing`);
            }
            /* The variant is still box-less: padding is the only thing that moved. */
            assert.equal(await own('text-standalone', 'border-top-width'), '0px');
            assert.equal(parseColor(await own('text-standalone', 'background-color')).a, 0);
            report.checks.push({ item: 'OB-04', width, padding });
        }
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.waitForTimeout(40);

        /* ── OB-07: one platinum date control on every route ─────────────── */
        const platinum = parseColor(await token('--color-surface-muted'));
        const white = parseColor(await token('--color-surface'));
        const dateSurfaces = {
            plain: parseColor(await own('date-wrap-plain', 'background-color')),
            onSalesPage: parseColor(await own('date-wrap-sales', 'background-color')),
        };
        for (const [where, colour] of Object.entries(dateSurfaces)) {
            assert.ok(sameRgb(colour, platinum), `the date control is --color-surface-muted ${where} (${JSON.stringify(colour)})`);
            assert.equal(sameRgb(colour, white), false, `and not white ${where}`);
        }
        assert.deepEqual(dateSurfaces.onSalesPage, dateSurfaces.plain, 'one surface, on /sales/* and off it');
        /* The focus ring survived the removal. */
        const dateFocus = await page.$eval('#date-wrap-sales', (node) => {
            node.focus();
            const style = getComputedStyle(node);
            return { borderColor: style.borderTopColor, boxShadow: style.boxShadow };
        });
        const focusToken = parseColor(await token('--color-focus'));
        assert.ok(sameRgb(parseColor(dateFocus.borderColor), focusToken), 'the focused date control borders with --color-focus');
        assert.match(dateFocus.boxShadow, /rgb/, 'and still paints its halo');
        report.checks.push({ item: 'OB-07', platinum, white, dateSurfaces, dateFocus });

        /* ── OB-08: the two pills on the semantic pairs ──────────────────── */
        const pillReport = {};
        const measurePills = async (scheme) => {
            const canvas = parseColor(await token('--color-surface'));
            const result = {};
            for (const [id, inkToken, softToken] of [
                ['pill-danger', '--color-danger', '--color-danger-soft'],
                ['pill-info', '--color-info', '--color-info-soft'],
            ]) {
                const ink = parseColor(await own(id, 'color'));
                const surface = parseColor(await own(id, 'background-color'));
                assert.ok(sameRgb(ink, parseColor(await token(inkToken))), `${scheme}: ${id} ink is ${inkToken}`);
                assert.ok(sameRgb(surface, parseColor(await token(softToken)), 3), `${scheme}: ${id} surface is ${softToken}`);
                for (const retired of RETIRED_PILL_INK) {
                    assert.equal(sameRgb(ink, retired), false, `${scheme}: ${id} is not the retired literal`);
                }
                const ratio = contrast(ink, over(surface, canvas));
                assert.ok(ratio >= 4.5, `${scheme}: ${id} clears WCAG AA for 11px text (${ratio.toFixed(2)}:1)`);
                result[id] = { ink, surface, contrast: Number(ratio.toFixed(2)) };
            }
            return result;
        };
        pillReport.light = await measurePills('light');
        /* theme.css switches on [data-theme="dark"], not on the media query
           (it is an app setting, not an OS one), so set the attribute the
           shell sets. */
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
        await page.waitForTimeout(40);
        pillReport.dark = await measurePills('dark');
        assert.equal(sameRgb(pillReport.light['pill-info'].ink, pillReport.dark['pill-info'].ink), false,
            'the info pill now follows the dark theme, which the old literal never did');
        await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
        await page.waitForTimeout(40);
        report.checks.push({ item: 'OB-08', ...pillReport });

        /* ── OB-27: the focus pair actually paints ───────────────────────── */
        const goldToken = parseColor(await token('--gold'));
        const focusRingToken = parseColor(await token('--color-focus-ring'));
        /* Five of the owner's twelve, each a rule shared.css alone owns (no
           later sheet re-declares these selectors, so what is measured here is
           this change and nothing else). */
        const focusRings = {};
        for (const id of ['pager-btn', 'filter-chip', 'entity-head', 'org-metric', 'org-link', 'daily-head', 'trend-toggle']) {
            const outline = parseColor(await focused(id, 'outline-color'));
            assert.ok(sameRgb(outline, focusToken), `#${id} outlines with --color-focus (${JSON.stringify(outline)})`);
            assert.equal(sameRgb(outline, goldToken), false, `#${id} is no longer the --gold alias`);
            focusRings[id] = outline;
        }
        /* The grouped sales-card rule that had to be split is MEASURED, not
           assumed. Its halo is `0 0 0 var(--app-focus-width) <colour>`, and
           --app-focus-width is defined nowhere in web/src, so the whole
           box-shadow is invalid at computed-value time and the halo has never
           painted — before this change or after it. That is recorded here as
           an observation and raised as a follow-up rather than "fixed" inside
           an item whose scope was the focus COLOUR. The border on the same
           rule is valid, so it is what the split is checked on: the focused
           card and the hovered card must not differ, because the owner kept
           the accent border identical in both. */
        const goldGlow = parseColor(await token('--gold-glow'));
        const cardFocus = await page.$eval('#breakdown-card', (node) => {
            node.focus();
            const style = getComputedStyle(node);
            return { boxShadow: style.boxShadow, borderColor: style.borderTopColor };
        });
        /* The .drawer-scrim probe covers the viewport; let the pointer through
           it. Only pointer-events is touched, so its colour still reads true
           for the OB-09 comparison below. */
        await page.$eval('#drawer-scrim', (node) => { node.style.pointerEvents = 'none'; });
        await page.hover('#showroom-card');
        await page.waitForTimeout(40);
        const cardHover = { boxShadow: await own('showroom-card', 'box-shadow'), borderColor: await own('showroom-card', 'border-top-color') };
        assert.equal(cardFocus.boxShadow, 'none',
            `the sales-card halo still does not paint, because --app-focus-width is undefined (${cardFocus.boxShadow})`);
        assert.equal(cardHover.boxShadow, 'none', 'the hover glow does not paint either, for the same reason');
        assert.equal(cardFocus.borderColor, cardHover.borderColor,
            'the accent border the owner kept is identical on the focused and the hovered card');
        report.checks.push({
            item: 'OB-27', focusToken, gold: goldToken, goldGlow, focusRingToken, focusRings,
            salesCard: { focus: cardFocus, hover: cardHover, note: '--app-focus-width is undefined in web/src, so neither halo paints; follow-up raised' },
        });

        /* ── OB-09: the phone picker scrim ──────────────────────────────── */
        const scrims = [];
        for (const width of [390, 760]) {
            await page.setViewportSize({ width, height: 900 });
            await page.waitForTimeout(40);
            const productContent = await pseudo('product-picker', 'content');
            const branchContent = await pseudo('branch-picker', 'content');
            const plainContent = await pseudo('plain-picker', 'content');
            assert.notEqual(productContent, 'none', `${width}px: the product picker paints a scrim`);
            assert.notEqual(branchContent, 'none', `${width}px: the branch switch paints a scrim`);
            const productScrim = parseColor(await pseudo('product-picker', 'background-color'));
            const drawerScrim = parseColor(await own('drawer-scrim', 'background-color'));
            assert.ok(productScrim.a > 0.05, `${width}px: the scrim actually paints (alpha ${productScrim.a})`);
            assert.deepEqual(productScrim, drawerScrim, `${width}px: it is exactly what .drawer-scrim.is-open paints`);
            if (width < 721) {
                assert.equal(plainContent, 'none',
                    `${width}px: an unscoped .ss dropdown still has no scrim, so the suppression is scoped and not deleted`);
            }
            scrims.push({ width, productContent, branchContent, plainContent, productScrim, drawerScrim });
        }
        report.checks.push({ item: 'OB-09', scrims });

        /* OB-04 again at the phone width the scrim run left us on, so the
           padding result is not a 1440-only measurement. */
        await page.setViewportSize({ width: 390, height: 900 });
        await page.waitForTimeout(40);
        assert.equal(await own('text-in-sentence', 'padding-left'), '0px');
        assert.ok(Number.parseFloat(await own('text-standalone', 'padding-left')) > 0);

        assert.deepEqual(report.pageErrors, [], 'the harness raised no page error');
        report.status = 'pass';
    } catch (problem) {
        report.status = 'fail';
        report.error = String(problem?.message || problem);
        if (page) await page.screenshot({ path: path.join(output, 'owner-round-styles-failure.png'), fullPage: true }).catch(() => {});
        throw problem;
    } finally {
        await fs.writeFile(path.join(output, 'owner-round-styles-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
        await browser.close();
    }
};

await run();
console.log(`owner-round-styles: ${report.checks.length} checks passed; report in ${path.join(output, 'owner-round-styles-browser.json')}`);
