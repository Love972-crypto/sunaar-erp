/* DESIGN-R3-G2, rendered twin of web/test/design-r3-g2.test.mjs.
 *
 * The source test proves the declarations; this one proves the CASCADE — that
 * the new page chips, the ink selected states and the date control actually
 * win at runtime against the legacy generations still in globals.css (the
 * emerald .pill-soft, the tiny uppercase `.date-field span`, the phone label
 * pins). It builds the exact class names the components emit, injects every
 * stylesheet in the app's own order (globals → responsive-system → shared →
 * auth → shell → sales-overview → section-card → page sheets) and reads
 * computed styles at 1440 and 390. The wrapper is PageContainer's real
 * `app-page-container customer360-page`, NOT the legacy `.page` class (only
 * AppShell's loading fallback carries that), so the `.page h2/h3 !important`
 * type pins in globals.css do not reach this page and must not be assumed
 * away here either.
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

/* main.jsx's order, then the sheets a component or page imports. theme.css is
   @import-ed by globals.css, which does not resolve inside an inline <style>,
   so it is injected first by hand. */
const SHEETS = [
    'styles/theme.css', 'styles/globals.css', 'styles/responsive-system.css', 'components/shared/shared.css',
    'styles/auth.css', 'anvatrix/legacy-controls.css', 'styles/sales-overview.css', 'components/shared/section-card.css',
    'styles/targets.css', 'styles/targets-pages.css', 'styles/advance-orders.css',
    'pages/targets/TargetDashboard.css', 'pages/crm/Customer360.css',
];

const HARNESS = `
<div class="app-page-container customer360-page" id="harness">
  <section class="sov-card" id="card">
    <header class="sov-card__head">
      <h2 class="sov-card__heading">
        <button type="button" class="sov-card__toggle" aria-expanded="true">
          <span class="sov-card__chev"></span>
          <span class="sov-card__title" id="card-title">Current (as of 14 Sept 2026, 11:30 IST)</span>
          <span class="sov-card__sub" id="card-sub">All available history</span>
        </button>
      </h2>
    </header>
  </section>

  <div id="summary">
    <h2 class="customer360-task__name" id="task-name">Synthetic Harness Customer</h2>
    <a class="app-button app-button--secondary app-button--md customer360-task__open" id="open360" href="#"><span class="app-button__label">Open Customer 360</span></a>
    <span class="customer360-chip" id="chip-workflow">Thank you purchase</span>
    <span class="customer360-chip" id="chip-due">Due 14 Sept 2026, 11:30 IST · 24 h</span>
    <span class="customer360-chip customer360-chip--success" id="chip-success">Connected · Satisfied</span>
    <span class="customer360-chip customer360-chip--provenance" id="chip-ice">Kitty callback</span>
    <span class="customer360-chip customer360-chip--bad" id="chip-bad">Do not contact</span>
    <span class="pill pill-soft" id="legacy-pill-soft">Legacy emerald pill</span>
  </div>

  <div class="customer360-dial" id="dial">
    <div class="customer360-dial__number" id="dial-number">
      <div class="customer360-cell"><small>Customer's number · task assigned to you</small><strong id="dial-value">9000000000</strong></div>
      <span class="customer360-chip customer360-chip--bad" id="dial-badge">Do not contact</span>
    </div>
    <button type="button" class="app-button app-button--primary app-button--lg customer360-dial__action app-button--full-mobile" id="dial-action"><span class="app-button__label">Dial on phone</span></button>
  </div>

  <div id="options">
    <button type="button" role="radio" aria-checked="true" class="app-button app-button--secondary app-button--md customer360-choice" id="choice-on"><span class="app-button__label">Follow-up</span></button>
    <button type="button" role="radio" aria-checked="false" class="app-button app-button--secondary app-button--md customer360-choice" id="choice-off"><span class="app-button__label">Outbound</span></button>
    <button type="button" role="tab" aria-selected="true" class="app-button app-button--secondary app-button--sm customer360-filled-tab" id="tab-on"><span class="app-button__label">Follow-up tasks</span></button>
    <button type="button" class="app-button app-button--primary app-button--md" id="save"><span class="app-button__label">Save call log</span></button>
  </div>

  <p class="customer360-note customer360-note--provenance" id="note-ice" role="status">Scheme calling remarks are unavailable right now. Other remarks are shown.</p>
  <p class="customer360-note" id="note-plain">Nothing here calls or messages a customer.</p>

  <label class="date-field date-display-field" id="date-field">
    <span class="app-field__label date-display-field__label" id="date-label">Called on · IST</span>
    <div class="date-display-input-wrap" id="date-wrap" role="button" tabindex="0">
      <span class="date-display-input-wrap__icon" id="date-icon"></span>
      <strong class="date-display-value is-placeholder" id="date-value">Choose a date</strong>
    </div>
  </label>
  <div class="app-input-shell" id="input-shell"><input class="app-input" id="input-control" type="text" value="11:30"></div>
</div>

<!-- The SAME shared control on any other route (no .customer360-page above
     it): D-tokens-3 keeps it on the platinum surface, and
     dashboard-design-qa.browser.mjs measures it there. Since the owner's
     20-Sep answer the .customer360-page control reads the same platinum, so
     the pair here proves the two now agree rather than differing. -->
<div class="app-page-container" id="other-page">
  <label class="date-field date-display-field" id="other-date-field">
    <span class="app-field__label date-display-field__label" id="other-date-label">Sale date</span>
    <div class="date-display-input-wrap" id="other-date-wrap" role="button" tabindex="0">
      <span class="date-display-input-wrap__icon"></span>
      <strong class="date-display-value is-placeholder">Any day</strong>
    </div>
  </label>
</div>

<div class="tgx" id="tgx">
  <div class="tva-tabs" id="tgx-class-tabs">
    <button type="button" class="app-button app-button--secondary app-button--md" aria-selected="true" id="tgx-tab-on"><span class="app-button__label">Payout</span></button>
  </div>
</div>
<div class="tgx tgx--achievement" id="tgx-ach">
  <div class="tgx-tabs">
    <!-- The real markup: TargetDashboard.jsx marks the chosen view with
         aria-pressed on an AppButton, never a class (CLEANUP-SWEEP). -->
    <button type="button" class="app-button app-button--secondary app-button--md" aria-pressed="true" id="ach-tab-on"><span class="app-button__label">Showrooms</span></button>
  </div>
</div>
<div class="tva-tabs" id="plain-tabs">
  <button type="button" class="is-active" id="plain-tab-on">Payout</button>
</div>
<div class="aox-queue-tabs" id="aox-queue">
  <button type="button" class="app-button app-button--secondary is-active" id="aox-tab-on"><span class="app-button__label">Due today <span class="aox-queue-count" id="aox-count">3</span></span></button>
</div>
<div class="aox-source-toggle" id="aox-source">
  <button type="button" class="app-button app-button--secondary is-active" id="aox-source-on"><span class="app-button__label">Norm</span></button>
</div>
<button type="button" class="confirm-reason-chip is-active" id="reason-on">Wrong customer</button>

<!-- D-tokens-15: the sidebar, to prove the superseded dark generation in
     globals.css paints nothing any more and shell.css owns every surface. -->
<div class="shell" id="shell">
  <div class="sb-scrim is-open" id="scrim-open"></div>
  <div class="sb-scrim" id="scrim-closed"></div>
  <aside class="sb is-open" id="sb" aria-label="Primary navigation">
    <div class="sb-head" id="sb-head">
      <div class="sb-brand" id="sb-brand">
        <div class="brand-line" id="brand-line">Sunaar The Jeweller</div>
        <div class="brand-rule" id="brand-rule"></div>
      </div>
    </div>
    <nav class="sb-nav" id="sb-nav">
      <a class="sb-link" id="link-idle" href="#"><span>Dashboard</span></a>
      <a class="sb-link is-active" id="link-active" href="#"><svg id="link-active-svg" width="8" height="8"></svg><span>Sales</span></a>
      <div class="sb-group is-open" id="group-open">
        <button type="button" class="sb-group-head" id="group-head"><span>Stock</span></button>
        <div class="sb-children" id="sb-children"><a class="sb-sublink" id="sublink-idle" href="#"><span>Norms</span></a></div>
      </div>
    </nav>
    <div class="sb-foot" id="sb-foot">
      <div class="sb-user" id="sb-user">
        <div class="sb-user-info">
          <div class="sb-user-name" id="sb-user-name">Design Reviewer</div>
          <div class="sb-user-role" id="sb-user-role">Super Admin</div>
        </div>
      </div>
    </div>
  </aside>
</div>
<span id="probe"></span>
`;

const report = { fixtureOnly: true, network: 'none', checks: [], pageErrors: [] };
const near = (a, b, slack, what) => assert.ok(Math.abs(a - b) <= slack, `${what}: ${a} is within ${slack} of ${b}`);

const run = async () => {
    const styles = [];
    for (const sheet of SHEETS) {
        const css = await fs.readFile(path.join(SRC, sheet), 'utf8');
        /* @import inside an inline <style> would be invalid here; theme.css is
           injected on its own, first. */
        styles.push(css.replace(/@import[^;]*;/g, ''));
    }
    /* The installed system Chrome, as every other fixture here uses. */
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        /* Belt and braces: the harness needs no network at all. */
        await context.route('**/*', (route) => route.abort());
        const page = await context.newPage();
        page.on('pageerror', (error) => report.pageErrors.push(String(error)));
        await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${styles.join('\n')}</style></head><body>${HARNESS}</body></html>`,
            { waitUntil: 'domcontentloaded' });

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

        const INK = await token('--color-text');
        const INVERSE = await token('--color-text-inverse');
        const SURFACE = await token('--color-surface');
        const INSET = await token('--color-surface-inset');
        const TEXT_SOFT = await token('--color-text-soft');
        const BORDER = await token('--color-border');
        const SUCCESS = await token('--color-success');
        const SUCCESS_SOFT = await token('--color-success-soft');
        const ICE = await token('--color-provenance');
        const ICE_SOFT = await token('--color-provenance-soft');
        const ICE_BORDER = await token('--color-provenance-border');
        const DANGER = await token('--color-danger');
        const ACCENT_SOFT = await token('--color-accent-soft');
        const ACCENT_ACTIVE = await token('--color-accent-active');
        const ACCENT_HOVER = await token('--color-accent-hover');
        const GOLDS = new Set([ACCENT_SOFT, ACCENT_ACTIVE, ACCENT_HOVER]);

        /* ── D-Calling-workspace-deskto-6: chip semantics at runtime ────── */
        for (const id of ['chip-workflow', 'chip-due']) {
            assert.equal(await style(id, 'background-color'), INSET, `${id} is the platinum inset`);
            assert.equal(await style(id, 'color'), TEXT_SOFT, `${id} is soft ink, not emerald`);
            assert.equal(await style(id, 'border-top-color'), BORDER, `${id} keeps the platinum line`);
            near((await box(id)).h, 24, 2, `${id} is a 24px chip`);
        }
        assert.equal(await style('chip-success', 'color'), SUCCESS);
        assert.equal(await style('chip-success', 'background-color'), SUCCESS_SOFT);
        assert.equal(await style('chip-ice', 'color'), ICE);
        assert.equal(await style('chip-ice', 'background-color'), ICE_SOFT);
        assert.equal(await style('chip-bad', 'color'), DANGER);
        /* The legacy emerald rule still exists for the other pages, and it is
           NOT what a Calling-workspace chip renders as. */
        const legacy = await style('legacy-pill-soft', 'color');
        assert.notEqual(legacy, TEXT_SOFT, 'the legacy .pill-soft is still its own emerald');
        assert.notEqual(await style('chip-workflow', 'color'), legacy, 'a neutral fact no longer reads as a success');
        report.checks.push({ item: 'D-Calling-workspace-deskto-6', chips: 'pass', legacyPillSoft: legacy });

        /* ── D-Calling-workspace-deskto-8: h2 name and 44px button ──────── */
        const nameSize = parseFloat(await style('task-name', 'font-size'));
        near(nameSize, await px('--fs-xl'), 0.6, 'the name is on --fs-xl');
        assert.ok(nameSize >= 18 && nameSize <= 22.5, `the name is the canvas 22px heading (${nameSize})`);
        const open = await box('open360');
        assert.ok(open.h >= 43.5, `Open Customer 360 is a 44px control (${open.h})`);
        assert.equal(await style('open360', 'text-decoration-line'), 'none', 'a button, not an underlined link');
        assert.equal(await style('open360', 'background-color'), SURFACE, 'the secondary button surface');
        report.checks.push({ item: 'D-Calling-workspace-deskto-8', nameFontSize: nameSize, open360Height: open.h });

        /* ── D-Calling-workspace-mobile-3 / D-tokens-6: ink, not gold ───── */
        assert.equal(await style('choice-on', 'border-top-color'), INK, 'a chosen option has an ink border');
        assert.equal(await style('choice-on', 'background-color'), SURFACE, 'and stays white');
        assert.ok(!GOLDS.has(await style('choice-on', 'background-color')), 'a chosen option is never gold');
        near((await box('choice-on')).h, 44, 2, 'the option keeps its 44px height');
        assert.equal(await style('tab-on', 'background-color'), INK, 'a selected tab is the ink-filled segment');
        assert.equal(await style('tab-on', 'color'), INVERSE);
        /* Gold is still on the actions. */
        assert.equal(await style('save', 'background-color'), ACCENT_HOVER, 'Save call log keeps the action gold');
        assert.equal(await style('dial-action', 'background-color'), ACCENT_HOVER, 'so does Dial on phone');
        for (const [id, what] of [['tgx-tab-on', 'targets class tab'], ['ach-tab-on', 'achievement tab'], ['aox-tab-on', 'advance-orders queue tab'], ['aox-source-on', 'advance-orders source toggle']]) {
            assert.equal(await style(id, 'background-color'), INK, `${what}: ink fill`);
            assert.equal(await style(id, 'color'), INVERSE, `${what}: inverse label`);
            assert.ok(!GOLDS.has(await style(id, 'background-color')), `${what}: no gold`);
        }
        assert.equal(await style('aox-count', 'background-color'), SURFACE, 'the count badge sits on the surface');
        assert.equal(await style('aox-count', 'color'), INK, 'and stays readable on it');
        assert.equal(await style('plain-tab-on', 'color'), INK, 'the underline tab is ink, not the 3.2:1 gold');
        assert.equal(await style('plain-tab-on', 'border-bottom-color'), INK);
        near(parseFloat(await style('plain-tab-on', 'border-bottom-width')), 2, 0.5, 'a 2px ink rule');
        assert.equal(await style('reason-on', 'background-color'), SURFACE, 'a chosen reason chip is white');
        assert.equal(await style('reason-on', 'border-top-color'), INK, 'with an ink border');
        /* And it keeps that look under the pointer: the plain
           `.confirm-reason-chip:hover:not(:disabled)` is 0,3,0 and would
           otherwise repaint the SELECTED chip to the inset surface. */
        await page.hover('#reason-on');
        /* .confirm-reason-chip transitions its background, so the style is read
           only once every transition has finished — otherwise a mid-flight
           value would pass for the resting one. */
        const settle = async () => {
            await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'));
            await page.waitForTimeout(80);
        };
        await settle();
        assert.equal(await style('reason-on', 'background-color'), SURFACE, 'hovering the chosen reason chip keeps it white');
        assert.equal(await style('reason-on', 'color'), INK, 'and keeps its ink label');
        assert.equal(await style('reason-on', 'border-top-color'), INK, 'and its ink border');
        await page.mouse.move(0, 0);
        report.checks.push({ item: 'D-tokens-6', inkSelectedStates: 'pass', goldStaysOnActions: 'pass', selectedChipHover: 'pass' });

        /* ── D-Calling-workspace-mobile-6: the dial card's primary ──────── */
        const dialAction = await box('dial-action');
        const dialNumber = await box('dial-number');
        assert.ok(dialAction.h >= 47.5, `Dial on phone is 48px (${dialAction.h})`);
        assert.ok(dialAction.y >= dialNumber.y + dialNumber.h - 1, 'it sits on its own line under the number block');
        report.checks.push({ item: 'D-Calling-workspace-mobile-6', desktopHeight: dialAction.h });

        /* ── D-Calling-workspace-mobile-12: the provenance notice ───────── */
        assert.equal(await style('note-ice', 'background-color'), ICE_SOFT);
        assert.equal(await style('note-ice', 'border-top-color'), ICE_BORDER);
        assert.notEqual(await style('note-ice', 'background-color'), await style('note-plain', 'background-color'),
            'a coverage notice no longer looks like every other explanation');
        report.checks.push({ item: 'D-Calling-workspace-mobile-12', provenanceNote: 'pass' });

        /* ── D-Calling-workspace-mobile-14: one label style, platinum field ── */
        const labelSize = parseFloat(await style('date-label', 'font-size'));
        near(labelSize, await px('--fs-label'), 0.6, 'the date label rides the shared label scale');
        assert.equal(await style('date-label', 'text-transform'), 'none', 'sentence case');
        const tracking = await style('date-label', 'letter-spacing');
        assert.ok(tracking === 'normal' || parseFloat(tracking) === 0, `no tracking (${tracking})`);
        /* One shared date control, one surface. The Calling workspace /
           Customer 360 white exception is gone: the owner settled it on 20-Sep,
           'the shared date control is platinum, not white'
           (docs/implementation/OWNER_DECISIONS_2026-09-14.md:164). Both this
           control and the same control on another route are measured here, so
           a re-introduced white scope would fail on the first one. */
        assert.equal(await style('date-wrap', 'background-color'), await token('--color-surface-muted'),
            'the date control is platinum here too (owner answer, 20-Sep)');
        assert.equal(await style('input-shell', 'background-color'), SURFACE, 'and that AppInput really is white');
        assert.equal(await style('other-date-wrap', 'background-color'), await token('--color-surface-muted'),
            'the same control on any other route keeps D-tokens-3 platinum');
        assert.notEqual(await style('date-wrap', 'background-color'), SURFACE,
            'and it is not the AppInput white beside it');
        assert.notEqual(await style('other-date-wrap', 'background-color'), SURFACE, 'no white date control anywhere');
        assert.equal(await style('date-wrap', 'border-top-color'), BORDER);
        const wrapBox = await box('date-wrap');
        /* The shared control floor is responsive-system.css's --control-h
           (48px on desktop), so the field is 44px or taller, never shorter. */
        assert.ok(wrapBox.h >= 43.5, `the date field clears the 44px touch target (${wrapBox.h})`);
        const iconBox = await box('date-icon');
        assert.ok(iconBox.x >= wrapBox.x && iconBox.x + iconBox.w <= wrapBox.x + wrapBox.w, 'the calendar icon is inside the field');
        report.checks.push({ item: 'D-Calling-workspace-mobile-14', labelFontSize: labelSize, fieldHeight: wrapBox.h,
            inCallingWorkspace: await style('date-wrap', 'background-color'), onEveryOtherRoute: await style('other-date-wrap', 'background-color') });

        /* ── D-tokens-15: the sidebar is painted from tokens only ───────── */
        const GLASS_STRONG = await page.$eval('#probe', (node) => {
            node.style.backgroundColor = 'var(--glass-fill-strong)';
            return getComputedStyle(node).backgroundColor;
        });
        const ACCENT_BORDER = await token('--color-accent-border');
        assert.equal(await style('sb', 'background-color'), GLASS_STRONG, 'the sidebar surface is the glass token, not the dark generation');
        assert.equal(await style('sb', 'background-image'), 'none', 'no dark gradient and no gold hairline pattern is left');
        assert.equal(await style('sb', 'border-right-color'), BORDER, 'the sidebar edge is the platinum line');
        assert.equal(await style('brand-line', 'color'), INK, 'the brand line is ink, not gold');
        /* D-tokens-18: a gold hairline rule is --color-accent-hover. */
        assert.equal(await style('brand-rule', 'background-color'), ACCENT_HOVER, 'the brand rule is the accent-hover token');
        assert.equal(await style('brand-rule', 'background-image'), 'none', 'not a gold gradient');
        assert.equal(await style('link-idle', 'color'), TEXT_SOFT, 'an idle nav item is soft ink');
        assert.equal(await style('link-active', 'background-color'), ACCENT_SOFT, 'the active nav item is the accent wash');
        assert.equal(await style('link-active', 'background-image'), 'none', 'not the old gold-to-emerald gradient');
        assert.equal(await style('link-active', 'border-top-color'), ACCENT_BORDER);
        assert.equal(await style('link-active', 'box-shadow'), 'none', 'no inset gold bar');
        assert.equal(await style('link-active', 'color'), INK, 'active nav text is ink, never inverse on a dark pill');
        assert.equal(await style('link-active-svg', 'color'), INK, 'its icon follows the text, not gold');
        assert.equal(await style('group-head', 'background-color'), INSET, 'an open group head is the platinum inset');
        assert.equal(await style('sb-children', 'border-left-color'), BORDER);
        assert.equal(await style('sb-user', 'background-color'), INSET);
        assert.equal(await style('sb-user-name', 'color'), INK);
        assert.equal(await style('sb-user-role', 'color'), await token('--color-text-muted'));
        /* The veil is one colour open and closed, so closing the drawer fades
           it out instead of snapping it away. */
        const veil = await style('scrim-open', 'background-color');
        assert.equal(await style('scrim-closed', 'background-color'), veil, 'the scrim keeps one veil colour through the fade');
        assert.doesNotMatch(veil, /^rgba\(20, (?:19, 17|25, 30)/, 'and it is the token veil, not a legacy literal');
        assert.equal(await style('scrim-closed', 'opacity'), '0', 'a closed scrim is still invisible');
        report.checks.push({ item: 'D-tokens-15', sidebar: 'tokens only', veil });

        /* ── 390px: the phone layout ────────────────────────────────────── */
        await page.setViewportSize({ width: 390, height: 900 });
        await page.waitForTimeout(60);
        /* web-15: the card sub takes a line of its own under the title. */
        const title = await box('card-title');
        const sub = await box('card-sub');
        assert.ok(sub.y >= title.y + title.h - 1, `the card sub drops under the title (title ${title.y}+${title.h}, sub ${sub.y})`);
        const titleLines = Math.round(title.h / parseFloat(await style('card-title', 'line-height')));
        assert.ok(titleLines <= 2, `the title no longer wraps to three lines (${titleLines})`);
        /* mobile-6: Dial on phone fills the width and the badge stacks. */
        const phoneAction = await box('dial-action');
        const phoneNumber = await box('dial-number');
        near(phoneAction.w, phoneNumber.w, 2, 'Dial on phone is full width on a phone');
        assert.ok(phoneAction.h >= 47.5, `and still 48px (${phoneAction.h})`);
        const phoneBadge = await box('dial-badge');
        const phoneValue = await box('dial-value');
        assert.ok(phoneBadge.y >= phoneValue.y + phoneValue.h - 1, 'the do-not-contact badge stacks under the number');
        /* web-13: the badge is a chip, not a cell. `align-items: stretch` on the
           stacked number row applies to both children, so without an
           align-self the 24px pill would take the whole card width with its
           text against the left edge. Its own text is the only thing that
           should set its width. */
        assert.ok(phoneBadge.w < phoneNumber.w * 0.7, `the badge keeps its intrinsic width (${phoneBadge.w} of ${phoneNumber.w})`);
        assert.ok(phoneBadge.x <= phoneValue.x + 1, 'and starts at the same edge as the number');
        near((await box('dial-badge')).h, 24, 2, 'and stays a 24px chip');
        /* deskto-8: the Open Customer 360 control clears 44px at 390 too. */
        const phoneOpen = await box('open360');
        assert.ok(phoneOpen.h >= 43.5, `Open Customer 360 clears the touch target at 390px (${phoneOpen.h})`);
        /* Chips are not controls: they stay 24px. */
        near((await box('chip-workflow')).h, 24, 2, 'a chip stays 24px on a phone');
        /* No horizontal overflow in the harness column. */
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 1, `no horizontal overflow at 390px (${overflow})`);
        report.checks.push({ item: 'D-Customer-360-profile-web-15', subOnItsOwnLine: 'pass', titleLines });
        report.checks.push({ width: 390, dialFullWidth: 'pass', touchTargets: 'pass', overflow,
            dialBadgeWidth: phoneBadge.w, dialNumberWidth: phoneNumber.w });

        assert.deepEqual(report.pageErrors, [], 'no page error');
        await fs.mkdir(output, { recursive: true });
        await fs.writeFile(path.join(output, 'design-r3-g2-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
        console.log(JSON.stringify({ fixture: 'design-r3-g2', checks: report.checks.length, pass: true }));
    } finally {
        await browser.close();
    }
};

run().catch(async (error) => {
    console.error(error);
    process.exitCode = 1;
});
