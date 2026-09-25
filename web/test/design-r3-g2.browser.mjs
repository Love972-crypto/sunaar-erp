/* DESIGN-R3-G2, rendered twin of web/test/design-r3-g2.test.mjs.
 *
 * The source test proves the declarations; this one proves the CASCADE — that
 * the Calling workspace's task panel, dial card, notices and option / tab
 * selected states actually win at runtime. It builds the exact class names the
 * components emit TODAY (the batch-18 anvatrix Button renders `ax-btn
 * ax-btn-<variant>`, the contact badge is an `ax-list-meta` span), injects every
 * stylesheet in the app's own order (globals → responsive-system → shared →
 * anvatrix.css with its @import chain inlined) and reads computed styles at
 * 1440 and on a 390 phone (a coarse pointer, as a real phone reports).
 *
 * It is a stylesheet harness, not a page render: no server, no /api call, no
 * network of any kind (about:blank plus inline <style>), so it cannot reach a
 * backend or a database. Token values are resolved from the live stylesheet
 * through probe elements, never hard-coded hex.
 *
 *   SUNAAR_QA_NODE_MODULES=<folder with playwright> node web/test/design-r3-g2.browser.mjs
 * It also runs under `npm run test:browser` (web/) with the other fixtures.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const WEB = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(WEB, '..', 'src');
const output = evidenceDir();

/* main.jsx's order. The pre-batch-18 theme.css, sales-overview.css,
   section-card.css and Customer360.css are gone: their rules live in
   anvatrix/*-bridge.css, reached through anvatrix.css's @import chain, which
   is inlined by hand because @import does not resolve in an inline <style>. */
const SHEETS = ['styles/globals.css', 'styles/responsive-system.css', 'components/shared/shared.css', 'anvatrix/anvatrix.css'];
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

/* CustomerFollowUps.jsx's task panel, dial card, ChoiceGroup and TabStrip. */
// Retired: pre-batch-18 design (.customer360-chip platinum / emerald / ice chip colours; the chips are anvatrix badges and list meta now).
// Retired: pre-batch-18 design (the Customer 360 .sov-card sub dropping under its title; Customer 360 no longer renders SectionCard).
// Retired: pre-batch-18 design (platinum .date-display-input-wrap in the Calling workspace; it uses the anvatrix DateField now).
// Retired: pre-batch-18 design (ink-filled .tgx / .tva-tabs / .aox-* / .confirm-reason-chip selected states and gold actions).
// Retired: pre-batch-18 design (the .sb sidebar painted from Pearl tokens; the anvatrix shell nav replaced it).
const HARNESS = `
<div class="ax-root" data-theme="light" id="root">
<div class="app-page-container" id="harness">
  <div id="summary" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
    <div class="customer360-cell"><h2 class="customer360-task__name" id="task-name">Synthetic Harness Customer</h2><small>ID C-1 · QA · unassigned</small></div>
    <a class="ax-btn ax-btn-secondary customer360-task__open" id="open360" href="#">Open Customer 360</a>
  </div>

  <div class="customer360-dial" id="dial">
    <div class="customer360-dial__number" id="dial-number">
      <div class="customer360-cell"><small>Customer's number · task assigned to you</small><strong id="dial-value">9000000000</strong></div>
      <span class="ax-list-meta" style="color: var(--danger)" id="dial-badge">Do not contact</span>
    </div>
    <button type="button" class="ax-btn ax-btn-primary ax-btn-lg customer360-dial__action" id="dial-action"><span>Dial on phone</span></button>
  </div>

  <div class="ax-field">
    <span class="ax-field-label" id="choice-label">Call type</span>
    <div role="radiogroup" aria-labelledby="choice-label" id="options" style="display:flex;flex-wrap:wrap;gap:8px">
      <span><button type="button" role="radio" aria-checked="true" class="ax-btn ax-btn-secondary customer360-choice" id="choice-on"><span>Follow-up</span></button></span>
      <span><button type="button" role="radio" aria-checked="false" class="ax-btn ax-btn-outline customer360-choice" id="choice-off"><span>Outbound</span></button></span>
    </div>
  </div>
  <div role="tablist" aria-label="Queues" style="display:flex;gap:8px">
    <span><button type="button" role="tab" aria-selected="true" class="ax-btn ax-btn-secondary ax-btn-sm customer360-filled-tab" id="tab-on"><span>Follow-up tasks</span></button></span>
    <span><button type="button" role="tab" aria-selected="false" class="ax-btn ax-btn-ghost ax-btn-sm customer360-filled-tab" id="tab-off"><span>Outbound</span></button></span>
  </div>
  <button type="button" class="ax-btn ax-btn-primary" id="save"><span>Save call log</span></button>

  <p class="customer360-note customer360-note--provenance" id="note-ice" role="status">Scheme calling remarks are unavailable right now. Other remarks are shown.</p>
  <p class="customer360-note" id="note-plain">Nothing here calls or messages a customer.</p>
</div>
<span id="probe"></span>
</div>
`;

const report = { fixtureOnly: true, network: 'none', checks: [], findings: [], pageErrors: [] };
const near = (a, b, slack, what) => assert.ok(Math.abs(a - b) <= slack, `${what}: ${a} is within ${slack} of ${b}`);
const TOUCH = 44;

const run = async () => {
    const styles = [];
    for (const sheet of SHEETS) styles.push(await inlineImports(path.join(SRC, sheet)));
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles.join('\n')}</style></head><body>${HARNESS}</body></html>`;
    /* The installed system Chrome, as every other fixture here uses. */
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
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
        let page = await open({ viewport: { width: 1440, height: 1000 } });

        /* Token values read from the live stylesheet, so nothing is hard-coded. */
        const token = (name) => page.$eval('#probe', (node, prop) => {
            node.style.color = `var(${prop})`;
            return getComputedStyle(node).color;
        }, name);
        const px = (name) => page.$eval('#probe', (node, prop) => {
            node.style.fontSize = `var(${prop})`;
            return parseFloat(getComputedStyle(node).fontSize);
        }, name);
        const style = (id, prop) => page.$eval(`#${id}`, (node, p) => getComputedStyle(node).getPropertyValue(p), prop);
        const box = (id) => page.$eval(`#${id}`, (node) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
        /* Everything a sighted user can use to tell two buttons apart. */
        const look = (id) => page.$eval(`#${id}`, (node) => {
            const s = getComputedStyle(node); const before = getComputedStyle(node, '::before');
            return [s.backgroundColor, s.color, s.borderTopColor, s.borderTopWidth, s.boxShadow, s.fontWeight, s.textDecorationLine, before.content, before.borderTopWidth].join(' | ');
        });

        /* ── D-Calling-workspace-deskto-8: the h2 name and a real button ──── */
        const nameSize = parseFloat(await style('task-name', 'font-size'));
        near(nameSize, await px('--fs-xl'), 0.6, 'the name is on --fs-xl');
        assert.equal(await style('open360', 'text-decoration-line'), 'none', 'Open Customer 360 is a button, not an underlined link');
        assert.equal(await style('open360', 'background-color'), await page.$eval('#probe', (node) => { node.style.color = 'var(--brand-soft)'; return getComputedStyle(node).color; }),
            'Open Customer 360 wears the anvatrix secondary button surface');
        report.checks.push({ item: 'D-Calling-workspace-deskto-8', nameFontSize: nameSize, open360Height: (await box('open360')).h });

        /* ── D-Calling-workspace-mobile-6: the dial card's primary ──────── */
        const dialAction = await box('dial-action');
        const dialNumber = await box('dial-number');
        assert.ok(dialAction.h >= TOUCH - 0.5, `Dial on phone is the 44px --control-lg (${dialAction.h})`);
        assert.ok(dialAction.y >= dialNumber.y + dialNumber.h - 1, 'it sits on its own line under the number block');
        assert.equal(await style('dial-action', 'background-color'), await token('--brand'), 'Dial on phone is the primary action');
        report.checks.push({ item: 'D-Calling-workspace-mobile-6', desktopHeight: dialAction.h });

        /* ── D-Calling-workspace-mobile-12: the provenance notice ───────── */
        assert.equal(await style('note-ice', 'background-color'), await page.$eval('#probe', (node) => { node.style.color = 'var(--brand-soft)'; return getComputedStyle(node).color; }));
        assert.notEqual(await style('note-ice', 'background-color'), await style('note-plain', 'background-color'),
            'a coverage notice does not look like every other explanation');
        assert.notEqual(await style('note-ice', 'border-top-width'), await style('note-plain', 'border-top-width'), 'and it is outlined');
        report.checks.push({ item: 'D-Calling-workspace-mobile-12', provenanceNote: 'pass' });

        /* ── D-Calling-workspace-mobile-3 / D-tokens-6: a chosen option and a
           selected tab must LOOK chosen, not only say so to a screen reader
           (WCAG 1.4.1 / 1.3.1). Recorded here, asserted at the end so the
           phone checks below still run. */
        const choiceOn = await look('choice-on'); const choiceOff = await look('choice-off');
        const tabOn = await look('tab-on'); const tabOff = await look('tab-off');
        if (choiceOn === choiceOff) report.findings.push(`a checked ChoiceGroup option (role=radio aria-checked=true) renders exactly like an unchecked one: ${choiceOn}`);
        if (tabOn === tabOff) report.findings.push(`a selected filled tab (role=tab aria-selected=true) renders exactly like an unselected one: ${tabOn}`);
        /* FU-01 / FU-02 (owner decision 25-Sep-2026): in the new design's own
           selected style - the chosen option is the pressed chip (brand border
           and ring, filled brand dot), the selected tab carries the brand tab
           underline - never the old ink fill, never gold. */
        const before = (id, prop) => page.$eval(`#${id}`, (node, p) => getComputedStyle(node, '::before').getPropertyValue(p), prop);
        const brand = await token('--brand');
        assert.equal(await style('choice-on', 'border-top-color'), brand, 'the chosen option has the brand border');
        assert.ok((await style('choice-on', 'box-shadow')).includes(brand), 'and the brand ring');
        assert.equal(await before('choice-on', 'border-top-width'), '4px', 'a filled radio dot');
        assert.equal(await before('choice-on', 'border-top-color'), brand, 'in brand');
        assert.equal(await before('choice-off', 'border-top-width'), '1px', 'an unchosen option shows an empty dot');
        assert.ok((await style('tab-on', 'box-shadow')).includes(brand), 'the selected tab carries the brand underline');
        assert.equal(await style('tab-on', 'color'), await token('--brand-ink'), 'on a brand-ink label');
        for (const id of ['choice-on', 'tab-on']) {
            assert.notEqual(await style(id, 'background-color'), await token('--ink'), `${id}: never the old ink fill`);
            assert.notEqual(await style(id, 'background-color'), brand, `${id}: never the gold/primary action fill`);
        }
        report.checks.push({ item: 'D-tokens-6', choiceOn, choiceOff, tabOn, tabOff });

        /* ── 390 phone (coarse pointer) ─────────────────────────────────── */
        await page.context().close();
        page = await open({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
        /* mobile-6: the badge stacks under the number; Dial on phone keeps the target. */
        const phoneAction = await box('dial-action');
        assert.ok(phoneAction.h >= TOUCH - 0.5, `Dial on phone clears the 44px touch target at 390 (${phoneAction.h})`);
        const phoneBadge = await box('dial-badge');
        const phoneValue = await box('dial-value');
        assert.ok(phoneBadge.y >= phoneValue.y + phoneValue.h - 1, 'the do-not-contact badge stacks under the number');
        assert.ok(phoneBadge.x <= phoneValue.x + 1, 'and starts at the same edge as the number');
        // Retired: pre-batch-18 design (Dial on phone stretched full width and the badge kept a 24px chip box on phones).
        /* deskto-8 / tokens: every control on the panel clears 44px on a phone. */
        for (const id of ['open360', 'choice-on', 'choice-off', 'tab-on', 'tab-off', 'save']) {
            const b = await box(id);
            assert.ok(b.h >= TOUCH - 0.5, `${id} clears the 44px touch target at 390 (${b.h})`);
        }
        /* No horizontal overflow in the harness column. */
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 1, `no horizontal overflow at 390px (${overflow})`);
        report.checks.push({ width: 390, touchTargets: 'pass', overflow, dialBadgeWidth: phoneBadge.w });

        assert.deepEqual(report.pageErrors, [], 'no page error');
        /* App finding (not a design preference): a selected option or tab that
           renders exactly like an unselected one (the batch-18 regression, when
           the selected-state rules were still written for `.app-button`). */
        assert.deepEqual(report.findings, [], 'selected options and tabs are visibly different from unselected ones');
        await fs.mkdir(output, { recursive: true });
        await fs.writeFile(path.join(output, 'design-r3-g2-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
        console.log(JSON.stringify({ fixture: 'design-r3-g2', checks: report.checks.length, pass: true }));
    } catch (error) {
        await fs.mkdir(output, { recursive: true });
        await fs.writeFile(path.join(output, 'design-r3-g2-browser.json'), `${JSON.stringify({ ...report, failure: String(error?.message || error) }, null, 2)}\n`);
        throw error;
    } finally {
        await browser.close();
    }
};

run().catch(async (error) => {
    console.error(error);
    process.exitCode = 1;
});
