/* DESIGN-R4-G3, rendered twin of web/test/design-r4-g3.test.mjs.
 *
 * The source test proves the declarations; this one proves the CASCADE — that
 * the touch heights actually win at runtime against the legacy generations
 * still in globals.css (which sizes .sov-pager__btn from its own compact
 * padding), and that the provenance sub really renders in its own token
 * (--brand-ink since the batch-18 anvatrix design) rather than the muted grey.
 *
 * Measured at three widths — 1440 (mouse), 800 (tablet, where the audit found
 * a 24px pager button) and 390 (phone) — plus a
 * touch-enabled context at 1440 for the `(pointer: coarse)` branch, skipped
 * with a note when Chromium does not report a coarse pointer.
 *
 * It is a stylesheet harness, not a page render: no Vite, no server, no /api
 * call and no network of any kind (about:blank plus inline <style>), so it
 * cannot reach a backend or a database. Token values are resolved from the
 * live stylesheet through a probe element, never hard-coded.
 *
 *   SUNAAR_QA_NODE_MODULES=<folder with playwright> node web/test/design-r4-g3.browser.mjs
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
clearStaleFailure(output, 'design-r4-g3-failure.png');

/* main.jsx's order. The pre-batch-18 theme.css and section-card.css are gone:
   tokens now live in anvatrix/design/tokens.css and the SectionCard / Pager
   rules in anvatrix/section-card-bridge.css, all reached through the
   @import chain of anvatrix/anvatrix.css, which is inlined here by hand
   because @import does not resolve inside an inline <style>. */
const SHEETS = [
    'styles/globals.css', 'styles/responsive-system.css', 'components/shared/shared.css', 'anvatrix/anvatrix.css',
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

/* SectionCard's own header markup (the heading reset comes from
   section-card-bridge.css, so no inline style here either) and the shared
   compact Pager, inside the anvatrix root the app shell renders. */
// Retired: pre-batch-18 design (the old .sb sidebar's nested .sb-subgroup-head row; the anvatrix shell nav replaced it).
const HARNESS = `
<div class="ax-root" data-theme="light" id="root">
<div class="app-page-container" id="harness">
  <section class="sov-card" id="card">
    <header class="sov-card__head">
      <h2 class="sov-card__heading">
        <button type="button" class="sov-card__toggle" id="toggle" aria-expanded="true">
          <span class="sov-card__chev"></span>
          <span class="sov-card__title" id="card-title">Previous remarks</span>
          <span class="sov-card__sub" id="sub-muted">Newest first · earlier remarks stay</span>
        </button>
      </h2>
    </header>
  </section>

  <section class="sov-card" id="card-ice">
    <header class="sov-card__head">
      <h2 class="sov-card__heading">
        <button type="button" class="sov-card__toggle" id="toggle-ice" aria-expanded="true">
          <span class="sov-card__chev"></span>
          <span class="sov-card__title">Customer context</span>
          <span class="sov-card__sub sov-card__sub--provenance" id="sub-ice">Within your access · India time</span>
        </button>
      </h2>
    </header>
  </section>

  <div class="sov-pager" id="pager" role="navigation" aria-label="Pagination">
    <button type="button" class="sov-pager__btn" id="pager-prev">Prev</button>
    <span class="sov-pager__info">2 / 7</span>
    <button type="button" class="sov-pager__btn" id="pager-next">Next</button>
  </div>
</div>
<span id="probe"></span>
</div>
`;

const report = { fixture: 'design-r4-g3', fixtureOnly: true, network: 'none', checks: [], pageErrors: [] };
const TOUCH = 44;

const run = async () => {
    const styles = [];
    for (const sheet of SHEETS) {
        styles.push(await inlineImports(path.join(SRC, sheet)));
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles.join('\n')}</style></head><body>${HARNESS}</body></html>`;
    /* The installed system Chrome, as every other fixture here uses. */
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    let page;
    try {
        const open = async (options) => {
            const context = await browser.newContext(options);
            /* Belt and braces: the harness needs no network at all. */
            await context.route('**/*', (route) => route.abort());
            const opened = await context.newPage();
            opened.on('pageerror', (error) => report.pageErrors.push(String(error)));
            await opened.setContent(html, { waitUntil: 'domcontentloaded' });
            return opened;
        };
        page = await open({ viewport: { width: 1440, height: 1000 } });
        const token = (name) => page.$eval('#probe', (node, prop) => {
            node.style.color = `var(${prop})`;
            return getComputedStyle(node).color;
        }, name);
        const style = (id, prop) => page.$eval(`#${id}`, (node, p) => getComputedStyle(node).getPropertyValue(p), prop);
        const box = (id) => page.$eval(`#${id}`, (node) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });

        /* ── D-Calling-workspace-deskto-9: a provenance sub keeps its own tone ──
           Current anvatrix fact: the provenance sub is --brand-ink and an
           ordering sub stays --ink-muted (section-card-bridge.css). */
        const ICE = await token('--brand-ink');
        const MUTED = await token('--ink-muted');
        assert.notEqual(ICE, MUTED, 'the provenance token is not the muted grey to begin with');
        assert.equal(await style('sub-ice', 'color'), ICE, 'a provenance sub renders in --brand-ink');
        assert.equal(await style('sub-muted', 'color'), MUTED, 'an ordering sub keeps --ink-muted');
        /* Only the colour changes: the sub keeps its own size, tracking and caps. */
        for (const prop of ['font-size', 'letter-spacing', 'text-transform', 'font-weight']) {
            assert.equal(await style('sub-ice', prop), await style('sub-muted', prop), `the tone leaves ${prop} alone`);
        }
        report.checks.push({ item: 'D-Calling-workspace-deskto-9', provenanceSub: await style('sub-ice', 'color'), mutedSub: await style('sub-muted', 'color') });

        /* The same in the dark theme (anvatrix switches on .ax-root[data-theme]):
           the sub follows the dark token, and never falls back to the grey. */
        await page.$eval('#root', (node) => node.setAttribute('data-theme', 'dark'));
        const darkIce = await token('--brand-ink');
        assert.notEqual(darkIce, ICE, 'dark theme: --brand-ink really switched');
        assert.equal(await style('sub-ice', 'color'), darkIce, 'dark theme: the sub follows the dark --brand-ink');
        assert.notEqual(await style('sub-ice', 'color'), await style('sub-muted', 'color'), 'dark theme: it is still not the muted grey');
        report.checks.push({ item: 'D-Calling-workspace-deskto-9', darkProvenanceSub: darkIce });
        await page.$eval('#root', (node) => node.setAttribute('data-theme', 'light'));

        /* ── D-tokens-16: touch targets at every width ──────────────────── */
        const measure = async (width, expectWide) => {
            await page.setViewportSize({ width, height: 1000 });
            await page.waitForTimeout(60);
            const toggle = await box('toggle');
            const prev = await box('pager-prev');
            assert.ok(toggle.h >= TOUCH - 0.5, `${width}px: the collapse toggle is ${TOUCH}px tall (${toggle.h})`);
            if (expectWide) {
                assert.ok(toggle.w >= TOUCH - 0.5, `${width}px: the collapse toggle is ${TOUCH}px wide (${toggle.w})`);
                assert.ok(prev.h >= TOUCH - 0.5, `${width}px: a pager button is ${TOUCH}px tall (${prev.h})`);
                assert.ok(prev.w >= TOUCH - 0.5, `${width}px: a pager button is ${TOUCH}px wide (${prev.w})`);
            }
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            assert.ok(overflow <= 1, `${width}px: no horizontal overflow (${overflow})`);
            return { width, toggle, pagerButton: prev, overflow };
        };
        /* 1440: a mouse. The toggle keeps its 44px height; the compact pager
           stays compact. */
        const desktop = await measure(1440, false);
        assert.ok(desktop.pagerButton.h < TOUCH, `1440px: the pager stays the compact control for a mouse (${desktop.pagerButton.h})`);
        /* 800: a tablet — the width the audit measured at 24px. 390: a phone. */
        const tablet = await measure(800, true);
        const phone = await measure(390, true);
        report.checks.push({ item: 'D-tokens-16', widths: [desktop, tablet, phone] });

        /* A coarse pointer at a desktop width (a touch laptop, or a tablet
           docked to a large screen). Chromium reports `pointer: coarse` only
           when it emulates a touch device; when it does not, the source test's
           declaration check stands alone and this is recorded, not asserted. */
        await page.context().close();
        page = await open({ viewport: { width: 1440, height: 1000 }, hasTouch: true, isMobile: true });
        const coarse = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches);
        if (coarse) {
            const toggle = await box('toggle');
            const prev = await box('pager-prev');
            assert.ok(toggle.h >= TOUCH - 0.5 && toggle.w >= TOUCH - 0.5, `coarse pointer at 1440: the toggle is ${TOUCH} x ${TOUCH} (${toggle.w} x ${toggle.h})`);
            assert.ok(prev.h >= TOUCH - 0.5 && prev.w >= TOUCH - 0.5, `coarse pointer at 1440: a pager button is ${TOUCH} x ${TOUCH} (${prev.w} x ${prev.h})`);
            report.checks.push({ item: 'D-tokens-16', coarsePointerAt1440: { toggle, pagerButton: prev } });
        } else {
            report.checks.push({ item: 'D-tokens-16', coarsePointerAt1440: 'not emulable in this Chromium; the (pointer: coarse) branch is proved by design-r4-g3.test.mjs' });
        }

        assert.deepEqual(report.pageErrors, [], 'the harness raised no page error');
        report.status = 'pass';
    } catch (problem) {
        report.status = 'fail';
        report.error = String(problem?.message || problem);
        if (page) await page.screenshot({ path: path.join(output, 'design-r4-g3-failure.png'), fullPage: true }).catch(() => {});
        throw problem;
    } finally {
        await fs.writeFile(path.join(output, 'design-r4-g3-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
        await browser.close();
    }
};

await run();
console.log(`design-r4-g3: ${report.checks.length} checks passed; report in ${path.join(output, 'design-r4-g3-browser.json')}`);
