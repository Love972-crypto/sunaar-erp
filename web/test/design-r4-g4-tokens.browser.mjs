/* DESIGN-R4-G4 / D-tokens-14, rendered twin of web/test/design-r4-g4-tokens.test.mjs.
 *
 * The source test proves the declaration; this one proves the PAINT — that
 * color-mix(in srgb, var(--ink) 50%, transparent) (the batch-18 anvatrix ink;
 * it was --color-neutral-950 before) actually resolves on the /stock/norms
 * mobile product and branch pickers, that it is the same ink the anvatrix
 * drawer scrim (--overlay) is mixed from, and that the old indigo
 * rgba(16, 14, 36, 0.34) is nowhere on screen — in light and in dark.
 *
 * It also records the CASCADE that the audit note did not mention: globals.css
 * declares `.ss.is-open::before { content: none !important; }` inside
 * @media (max-width: 720px), so the picker scrim only ever paints in the
 * 721-767px band that shared.css's @media (max-width: 47.9375rem) covers. The
 * fixture measures both bands and asserts whichever is true at runtime, so the
 * numbers in the report are observations, not assumptions.
 *
 * Finally it walks document.styleSheets to show that the stock-age card, grid
 * and meter selectors D-tokens-14 deleted — and, since DESIGN-R4-G4-FU3, the
 * orphaned .sales-trend-matrix / .sales-trend-chart / .sales-bar-chart /
 * .sales-showroom-chart family — are not parsed any more, with a control group
 * of selectors that ARE present, because a walk that inspects nothing would
 * otherwise "prove" that too.
 *
 * It is a stylesheet harness, not a page render: no Vite, no server, no /api
 * call and no network of any kind (about:blank plus inline <style>), so it
 * cannot reach a backend or a database. Every colour is resolved from the live
 * stylesheet through a probe element; nothing is hard-coded but the retired
 * literal it must never equal.
 *
 *   SUNAAR_QA_NODE_MODULES=<folder with playwright> node web/test/design-r4-g4-tokens.browser.mjs
 * It also runs under `npm run test:browser` (web/) with the other fixtures.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const WEB = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(WEB, '..', 'src');
const output = evidenceDir();
clearStaleFailure(output, 'design-r4-g4-tokens-failure.png');

/* main.jsx's order. The pre-batch-18 theme.css is gone; tokens now come from
   anvatrix/design/tokens.css through the @import chain of anvatrix.css, which
   is inlined by hand because @import does not resolve inside an inline
   <style>. globals must stay in the list: it carries the competing
   `.ss.is-open::before` rules the picker scrim has to survive. */
const SHEETS = [
    'styles/globals.css', 'styles/responsive-system.css',
    'components/shared/shared.css', 'anvatrix/anvatrix.css',
];
const inlineImports = async (file) => {
    const css = await fs.readFile(file, 'utf8');
    const parts = [];
    let last = 0;
    for (const match of css.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)) {
        parts.push(css.slice(last, match.index), await inlineImports(path.join(path.dirname(file), match[1])));
        last = match.index + match[0].length;
    }
    parts.push(css.slice(last));
    return parts.join('\n');
};

/* The two pickers StockNorms renders on a phone, plus the anvatrix drawer
   scrim to compare against and a probe to read raw token values through, all
   inside the .ax-root the app shell renders (it carries data-theme). */
const HARNESS = `
<div class="ax-root" data-theme="light" id="root">
<div class="stock-matrix-page" id="page">
  <div class="mobile-product-picker">
    <div class="ss is-open" id="product-picker">
      <button type="button" class="ss-btn">All products</button>
      <div class="ss-panel"><div class="ss-opt">Gold chain</div></div>
    </div>
  </div>
  <div class="mobile-branch-switch">
    <div class="ss is-open" id="branch-picker">
      <button type="button" class="ss-btn">N18</button>
      <div class="ss-panel"><div class="ss-opt">KHO</div></div>
    </div>
  </div>
</div>
<div class="ax-drawer-scrim ax-overlay" data-state="open" id="drawer-scrim"></div>
<div class="ss is-open" id="plain-picker"><button type="button" class="ss-btn">Unscoped</button></div>
<span id="probe"></span>
</div>
`;

/* The literal D-tokens-14 retired. Written channel-wise so the assertion holds
   whatever notation the engine serialises to. */
const RETIRED_INDIGO = { r: 16, g: 14, b: 36 };

const report = {
    fixture: 'design-r4-g4-tokens',
    item: 'D-tokens-14',
    fixtureOnly: true,
    network: 'none',
    checks: [],
    pageErrors: [],
};

/** '#rrggbb' or 'rgb(a, b, c[, d])' or 'color(srgb …)' -> {r,g,b,a} in 0-255/0-1. */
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

const run = async () => {
    const styles = [];
    for (const sheet of SHEETS) {
        styles.push(await inlineImports(path.join(SRC, sheet)));
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${styles.join('\n')}</style></head><body>${HARNESS}</body></html>`;
    /* The installed system Chrome, as every other fixture here uses. */
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    let page;
    try {
        const context = await browser.newContext({ viewport: { width: 760, height: 1000 } });
        /* Belt and braces: the harness needs no network at all. */
        await context.route('**/*', (route) => route.abort());
        page = await context.newPage();
        page.on('pageerror', (error) => report.pageErrors.push(String(error)));
        await page.setContent(html, { waitUntil: 'domcontentloaded' });

        const token = (name) => page.$eval('#probe', (node, prop) => {
            node.style.color = `var(${prop})`;
            return getComputedStyle(node).color;
        }, name);
        const pseudo = (id, prop) => page.$eval(`#${id}`, (node, p) => getComputedStyle(node, '::before').getPropertyValue(p), prop);
        const own = (id, prop) => page.$eval(`#${id}`, (node, p) => getComputedStyle(node).getPropertyValue(p), prop);

        /* ── the band where shared.css owns the scrim: 721-767px ────────── */
        const scrimContent = await pseudo('product-picker', 'content');
        assert.notEqual(scrimContent, 'none', '760px: the picker scrim pseudo-element renders (shared.css wins here)');

        const neutral950 = parseColor(await token('--ink'));
        const productScrim = parseColor(await pseudo('product-picker', 'background-color'));
        const branchScrim = parseColor(await pseudo('branch-picker', 'background-color'));
        const drawerScrim = parseColor(await own('drawer-scrim', 'background-color'));

        /* It resolves at all: a broken color-mix would paint nothing. */
        assert.ok(productScrim.a > 0.05, `the picker scrim actually paints (alpha ${productScrim.a})`);
        /* It is 50% of the ink, the same ink the anvatrix --overlay is mixed
           from. */
        // Retired: pre-batch-18 design (picker scrim alpha equal to the old .drawer-scrim alpha; --overlay is 0.65).
        for (const channel of ['r', 'g', 'b']) {
            assert.ok(near(productScrim[channel], neutral950[channel]),
                `the picker scrim is --ink on ${channel} (${productScrim[channel]} vs ${neutral950[channel]})`);
            assert.ok(near(productScrim[channel], drawerScrim[channel]),
                `the picker scrim shares the drawer scrim's ink on ${channel} (${productScrim[channel]} vs ${drawerScrim[channel]})`);
        }
        assert.ok(near(productScrim.a * 100, 50, 1), `the picker scrim is 50% opaque (${productScrim.a})`);
        assert.deepEqual(branchScrim, productScrim, 'the branch switch scrim matches the product picker scrim');

        /* And it is no longer the retired indigo. */
        const isRetired = (c) => near(c.r, RETIRED_INDIGO.r) && near(c.g, RETIRED_INDIGO.g) && near(c.b, RETIRED_INDIGO.b);
        assert.equal(isRetired(productScrim), false, `the picker scrim is not rgba(16, 14, 36, …) any more (${JSON.stringify(productScrim)})`);
        report.checks.push({
            width: 760, scope: 'shared.css @media (max-width: 47.9375rem)',
            neutral950, productScrim, branchScrim, drawerScrim, content: scrimContent,
        });

        /* Dark theme (anvatrix switches on .ax-root[data-theme]): the picker
           scrim follows the dark ink token. The drawer scrim is recorded, not
           compared: in dark, --ink turns light while --overlay stays dark. */
        await page.$eval('#root', (node) => node.setAttribute('data-theme', 'dark'));
        await page.waitForTimeout(40);
        const darkNeutral = parseColor(await token('--ink'));
        const darkPicker = parseColor(await pseudo('product-picker', 'background-color'));
        const darkDrawer = parseColor(await own('drawer-scrim', 'background-color'));
        for (const channel of ['r', 'g', 'b']) {
            assert.ok(near(darkPicker[channel], darkNeutral[channel]),
                `dark theme: the picker scrim tracks --ink on ${channel} (${darkPicker[channel]} vs ${darkNeutral[channel]})`);
        }
        assert.equal(isRetired(darkPicker), false, 'dark theme: no retired indigo either');
        report.checks.push({ width: 760, colorScheme: 'dark', ink: darkNeutral, productScrim: darkPicker, drawerScrim: darkDrawer });
        await page.$eval('#root', (node) => node.setAttribute('data-theme', 'light'));

        /* ── below 721px globals.css suppresses the pseudo-element ──────── */
        await page.setViewportSize({ width: 390, height: 900 });
        await page.waitForTimeout(40);
        const phoneContent = await pseudo('product-picker', 'content');
        const phoneScrim = await pseudo('product-picker', 'background-color');
        /* Whatever the cascade does here, it must never be the retired indigo. */
        assert.equal(isRetired(parseColor(phoneScrim)), false, `390px: no retired indigo (${phoneScrim})`);
        report.checks.push({
            width: 390,
            note: 'globals.css declares `.ss.is-open::before { content: none !important; }` in @media (max-width: 720px)',
            content: phoneContent,
            backgroundColor: phoneScrim,
            scrimPaints: phoneContent !== 'none',
        });

        /* An unscoped picker is untouched by the .stock-matrix-page rules, so
           the fix stayed inside its page scope. */
        const plain = await pseudo('plain-picker', 'background-color');
        report.checks.push({ width: 390, plainPickerBackground: plain, plainPickerContent: await pseudo('plain-picker', 'content') });

        /* ── nothing on the norms page still asks for a deleted rule ──────
           selectorText must be tested INDEPENDENTLY of the recursion: in
           Chrome every CSSStyleRule also implements CSSGroupingRule, so
           `rule.cssRules` is a truthy (empty) CSSRuleList on an ordinary style
           rule, and an `else if (rule.selectorText)` branch would never run —
           the walk would inspect nothing and report [] whatever the sheets
           said. `control` is the guard against that regression: selectors that
           ARE in these five sheets and must be found, so an empty `deleted`
           list is a measurement rather than an artefact. */
        const selectorScan = await page.evaluate(() => {
            /* Deleted by D-tokens-14 — must not be parsed any more. Since
               DESIGN-R4-G4-FU3 the list also holds the trend-chart family:
               deleting SalesTrendMatrix.jsx and SalesTrendDrillPanel.jsx
               orphaned every .sales-trend-matrix / .sales-trend-chart /
               .sales-bar-chart / .sales-showroom-chart rule, the two
               design-r2-g2.test.mjs assertions that held them in place were
               retargeted at the data-card recipe, and the CSS is now gone. */
            const deleted = ['stock-age-summary-card', 'stock-category-age-grid', 'stock-age-meter',
                'sales-trend-matrix', 'sales-trend-chart', 'sales-bar-chart', 'sales-showroom-chart'];
            /* Present on purpose — proves the walk reads selectors at all.
               sales-breakdown-card replaced sales-trend-chart here when that
               family was deleted; it is the data-card recipe design-r2-g2 now
               pins, so it cannot quietly disappear without that test failing. */
            const control = ['ax-drawer-scrim', 'sales-breakdown-card'];
            const groups = [['deleted', deleted], ['control', control]];
            const hit = { deleted: [], control: [] };
            let styleRules = 0;
            let styleRulesWithTruthyCssRules = 0;
            const walk = (list) => {
                for (const rule of list) {
                    if (rule.selectorText) {
                        styleRules += 1;
                        if (rule.cssRules) styleRulesWithTruthyCssRules += 1;
                        for (const [key, names] of groups) {
                            for (const name of names) {
                                if (rule.selectorText.includes(name)) hit[key].push(rule.selectorText);
                            }
                        }
                    }
                    if (rule.cssRules) walk(rule.cssRules);
                }
            };
            for (const sheet of document.styleSheets) {
                let rules;
                try { rules = sheet.cssRules; } catch { continue; }
                walk(rules);
            }
            return {
                styleRules,
                styleRulesWithTruthyCssRules,
                deleted: [...new Set(hit.deleted)],
                control: [...new Set(hit.control)],
            };
        });
        assert.ok(selectorScan.styleRules > 100,
            `the walk actually inspected style rules (${selectorScan.styleRules})`);
        assert.ok(selectorScan.control.length >= 2,
            `the walk finds selectors that are present, so an empty deleted list means something (${JSON.stringify(selectorScan.control)})`);
        assert.deepEqual(selectorScan.deleted, [],
            'the deleted stock-age and trend-chart selectors are not in the parsed stylesheets');
        report.checks.push({
            styleRulesInspected: selectorScan.styleRules,
            styleRulesWithTruthyCssRules: selectorScan.styleRulesWithTruthyCssRules,
            deletedSelectorsStillParsed: selectorScan.deleted,
            controlSelectorsFound: selectorScan.control,
        });

        assert.deepEqual(report.pageErrors, [], 'the harness raised no page error');
        report.status = 'pass';
    } catch (problem) {
        report.status = 'fail';
        report.error = String(problem?.message || problem);
        if (page) await page.screenshot({ path: path.join(output, 'design-r4-g4-tokens-failure.png'), fullPage: true }).catch(() => {});
        throw problem;
    } finally {
        await fs.writeFile(path.join(output, 'design-r4-g4-tokens-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
        await browser.close();
    }
};

await run();
console.log(`design-r4-g4-tokens: ${report.checks.length} checks passed; report in ${path.join(output, 'design-r4-g4-tokens-browser.json')}`);
