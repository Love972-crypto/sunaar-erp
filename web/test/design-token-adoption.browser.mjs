/* U238 (W10-05 follow-up 11) — computed-style proof that adopting the caps
 * tracking, light weight and --space-2-5 tokens changed nothing visible.
 *
 * The real stylesheets, in main.jsx's order (globals.css, responsive-system.css,
 * shared.css, then anvatrix/anvatrix.css with its @import chain inlined — the
 * batch-18 anvatrix design moved the tokens to anvatrix/design/tokens.css and
 * the section-card / sales-overview / CRM rules into anvatrix/*-bridge.css) are
 * read from disk and set into a blank page inside the .ax-root the app shell
 * renders; every request is aborted, so nothing reaches a server. For each
 * adopted rule the browser's resolved value must equal the literal the rule
 * carried before U238: letter-spacing = old em × the element's own font size,
 * font-weight 300, and 0.625rem of padding where --space-2-5 lost its
 * fallback. It runs at 1440 and 360 wide (the ≤374 header rule has its own
 * tracking step).
 *
 * Needs no Vite server (run-fixtures may still hand it SUNAAR_QA_BASE; it is
 * ignored). From the repository root:
 *   SUNAAR_QA_NODE_MODULES=<playwright node_modules> \
 *   node web/test/design-token-adoption.browser.mjs
 * SUNAAR_QA_EVIDENCE_DIR, when set, receives design-token-adoption-browser.json.
 * The static twin is web/test/design-token-adoption.test.mjs. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(
    process.env.SUNAAR_QA_NODE_MODULES
        || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules',
    'playwright',
));
const evidenceDir = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
/* @import does not resolve inside an inline <style>, so the chain is inlined. */
const inlineImports = async (file) => {
    const css = await fs.readFile(path.resolve(file), 'utf8');
    const parts = [];
    let last = 0;
    for (const match of css.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)) {
        parts.push(css.slice(last, match.index), await inlineImports(path.join(path.dirname(file), match[1])));
        last = match.index + match[0].length;
    }
    parts.push(css.slice(last));
    return parts.join('\n');
};

// Retired: pre-batch-18 design (the OrderPeekDrawer inline .opd-banner padding; the anvatrix drawer has no banner rule).
const sheets = [
    await inlineImports('web/src/styles/globals.css'),
    await inlineImports('web/src/styles/responsive-system.css'),
    await inlineImports('web/src/components/shared/shared.css'),
    await inlineImports('web/src/anvatrix/anvatrix.css'),
];

/* id → the element that the adopted rule styles. */
const markup = `
<div class="ax-root" data-theme="light">
<div class="sov-card"><div id="card-title" class="sov-card__title">Showrooms</div><div id="card-sub" class="sov-card__sub">Month to date</div>
  <button id="pager-btn" class="sov-pager__btn">Next</button></div>
<div class="sov-table"><div id="tr-head" class="sov-tr sov-tr--head"><span>Showroom</span></div>
  <div class="sov-tr"><span class="sov-entity"><span id="entity-name" class="sov-entity__name">Synthetic showroom</span><span id="code" class="sov-code">S01</span></span></div></div>
<div class="sov-legend"><span id="legend-item" class="sov-legend__item">Gold</span></div>
<div class="crx">
  <div class="crx-bar"><span id="bar-label" class="crx-bar__label">Walk-ins</span><span id="bar-meta" class="crx-bar__meta">of 40</span></div>
  <div class="crx-metrics"><div><span id="metrics-span">Customers</span><strong>12</strong></div></div>
  <div class="crx-total"><span id="total-label" class="crx-total__label">Total</span></div>
  <div class="celeb-issues"><div class="celeb-issues__block"><h4 id="issues-h4">Missing dates</h4></div></div>
</div>
<div class="sales-page"><div class="sales-category-text"><span id="cat-item" class="sales-category-text__item">Gold</span></div></div>
<span id="probe"></span>
</div>`;

/* The literal each rule carried before U238. */
// Retired: pre-batch-18 design (.crx-pill / .crx-badge tracking; the anvatrix CRM pages no longer ship those classes).
// Retired: pre-batch-18 design (brand-loader.css .brand-loader__label / .brand-line tracking and indent; the anvatrix splash replaced the loader).
const TRACKING = [
    ['card-title', 0.04], ['card-sub', 0.08], ['pager-btn', 0.05],
    ['entity-name', 0.02], ['code', 0.08], ['legend-item', 0.06],
    ['bar-label', 0.03], ['metrics-span', 0.09], ['total-label', 0.10], ['issues-h4', 0.06],
];
const HEAD_TRACKING = { 1440: 0.10, 360: 0.03 };
/* The tokens U238 adopted, as the anvatrix token file defines them. */
const TOKENS = {
    '--letter-spacing-caps-03': '0.03em', '--letter-spacing-caps-04': '0.04em', '--letter-spacing-caps-05': '0.05em',
    '--letter-spacing-caps-06': '0.06em', '--letter-spacing-caps-08': '0.08em', '--letter-spacing-caps-09': '0.09em',
    '--letter-spacing-caps-10': '0.1em', '--font-weight-light': '300', '--space-2-5': '10px',
};
const report = { fixtureOnly: true, viewports: [], errors: [] };

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.route('**/*', (route) => route.abort());
    for (const width of [1440, 360]) {
        const page = await context.newPage();
        page.on('pageerror', (error) => report.errors.push(error.message));
        await page.setViewportSize({ width, height: 900 });
        await page.setContent(`<!doctype html><html><head>${sheets.map((css) => `<style>${css}</style>`).join('')}</head><body>${markup}</body></html>`);
        const measured = await page.evaluate((names) => {
            const px = (value) => Number.parseFloat(value);
            const probe = document.getElementById('probe');
            const tokens = Object.fromEntries(names.map((name) => [name, getComputedStyle(probe).getPropertyValue(name).trim()]));
            const out = { rootFontSize: px(getComputedStyle(document.documentElement).fontSize), tokens, items: {} };
            for (const el of document.querySelectorAll('[id]')) {
                const cs = getComputedStyle(el);
                out.items[el.id] = {
                    fontSize: px(cs.fontSize), letterSpacing: px(cs.letterSpacing), textIndent: px(cs.textIndent),
                    fontWeight: cs.fontWeight, paddingInline: px(cs.paddingInlineStart), paddingTop: px(cs.paddingTop),
                };
            }
            return out;
        }, Object.keys(TOKENS));
        for (const [name, value] of Object.entries(TOKENS)) assert.equal(measured.tokens[name], value, `${name} resolves to ${value} at ${width}`);
        const expectTracking = (id, em) => {
            const item = measured.items[id];
            assert.ok(item, `${id} rendered at ${width}`);
            assert.ok(Math.abs(item.letterSpacing - em * item.fontSize) < 0.01,
                `${id} at ${width}: letter-spacing ${item.letterSpacing}px = ${em}em × ${item.fontSize}px`);
        };
        for (const [id, em] of TRACKING) expectTracking(id, em);
        expectTracking('tr-head', HEAD_TRACKING[width]);
        assert.equal(measured.items['bar-meta'].fontWeight, '300', 'CRM bar meta stays light (300)');
        const halfStep = 0.625 * measured.rootFontSize;
        assert.ok(Math.abs(measured.items['cat-item'].paddingInline - halfStep) < 0.01, `sales category chip padding-inline ${measured.items['cat-item'].paddingInline}px = 0.625rem`);
        report.viewports.push({ width, ...measured });
        await page.close();
    }
    assert.deepEqual(report.errors, [], 'No page errors.');
    report.pass = true;
} catch (error) {
    report.failure = error.stack;
    throw error;
} finally {
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await fs.writeFile(path.join(evidenceDir, 'design-token-adoption-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    }
    await browser.close();
}
console.log(JSON.stringify({ pass: report.pass === true, viewports: report.viewports.map((v) => v.width), errors: report.errors }));
