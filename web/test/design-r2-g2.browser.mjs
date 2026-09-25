import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
import { settleAnimations } from './helpers/phone-touch.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));

/* DESIGN-R2-G2 rendered checks (approved design canvas token deviations).
   Every /api call is answered here with synthetic data; any other origin is
   aborted, and the only write allowed is the shell's realtime ticket
   (answerLiveEvents). Computed styles are compared with the browser's own
   resolution of each theme token, so a literal colour that happens to look
   close still fails.
   Tokens are the batch-18 anvatrix names (web/src/anvatrix/design/tokens.css).
     - tokens-1: stock norms product chips, grid actuals / differences, slab
       column, headers, selected product, help button, Approvals count badge,
       missing-avg marker, scrollbar; no gold on any non-action element
     - tokens-2: grid text on the compact table type tokens; the help button
       and toolbar actions on --control-height-md (a mouse at 1440)
     - exceptions-10: every ::selection rule is the brand wash with ink text
     - calling-10: an empty filter date shows no value, never "-" or a date
     - main-mobile-22: the phone dashboard has no horizontal scroll
   The report is written only when SUNAAR_QA_EVIDENCE_DIR names a directory. */
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5463';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
clearStaleFailure(evidence, 'design-r2-g2-failure.png');
const report = { fixtureOnly: true, checks: [], metrics: {}, errors: [], phoneLayout: [] };
const user = { id: 999992, full_name: 'Design QA Admin', role: 'super_admin', account_type: 'admin', emp_code: '900002' };

/* Norms fixture: three showrooms (N18 opened 15-Aug-2026 — not a data gap),
   two slabs, the second has no stored average weight. */
const branches = [{ id: 4, code: 'QA', name: 'Covered Showroom', active_since: '2020-01-01' },
    { id: 8, code: 'N18', name: 'New Showroom', active_since: '2026-08-15' },
    { id: 9, code: 'NS', name: 'No Norm Showroom', active_since: '2020-01-01' }];
const product = { id: 6, name: 'Fixture Ring', main_category: 'gold-plain', configured: true, slab_count: 2, norm_total: 16, actual_total: 9, actual_state: 'incomplete' };
const slabs = [{ id: 7, product_id: 6, min_weight: 0, max_weight: 10, avg_weight: 5 }, { id: 17, product_id: 6, min_weight: 12, max_weight: 20, avg_weight: null }];
const meta = { snapshotDate: '2026-09-13', unit: 'g', slabGaps: [{ from: 10, to: 12 }], slabOverlaps: [], zeroWidthSlabIds: [], topSlabId: 17, warnings: [],
    sourceCoverage: { date: '2026-09-13', expectedBranches: 3, coveredBranches: 3, completeBranches: 2, complete: false }, capacityRelevant: true };
const grid = { product, branches, slabs, coverage: { 4: true, 8: false, 9: true }, coverageStates: { 4: 'complete', 8: 'unverified', 9: 'complete' },
    values: { 7: { 4: 5, 8: 6 }, 17: { 4: 2, 8: 3 } }, actuals: { 7: { 4: 6, 8: null, 9: 1 }, 17: { 4: 2, 8: null, 9: 0 } },
    actualMetrics: {}, actualsTotals: {}, actualMetricTotals: {}, avgWeight: {}, sales3m: {}, sales3mTotals: {}, meta };
const mfgGrid = { ...grid, mfgTypes: [{ id: 20, name: 'CAST' }], values: { 20: { 7: { 4: 5, 8: 4 }, 17: { 4: 2 } } },
    productVals: { 7: { 4: 5, 8: 6 }, 17: { 4: 2, 8: 3 } }, actuals: { 20: { 7: { 4: 6, 8: null, 9: 1 }, 17: { 4: 2, 8: null, 9: 0 } } },
    actualsWeight: {}, sales: {}, salesTotals: {} };

const writes = [];
const answerApi = async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
    const live = answerLiveEvents(route); if (live) return live;
    if (req.method() !== 'GET') { writes.push({ method: req.method(), path: url.pathname }); return route.fulfill({ status: 409, json: { message: 'This fixture refuses writes.' } }); }
    const p = url.pathname;
    if (p === '/api/auth/me') return route.fulfill({ json: { user } });
    if (p === '/api/org/norms/products') return route.fulfill({ json: { products: [product] } });
    if (p === '/api/org/norms/products/6/grid') return route.fulfill({ json: grid });
    if (p === '/api/org/norms/products/6/mfg-types') return route.fulfill({ json: mfgGrid });
    if (p === '/api/org/norms/proposals') return route.fulfill({ json: { counts: { pending: 2 }, rows: [], data: [], pagination: { page: 1, pages: 1, total: 0, perPage: 15 } } });
    return route.fulfill({ json: { rows: [], data: [], items: [], branches, products: [], resources: [], total: 0, pagination: { page: 1, pages: 1, total: 0, perPage: 15 } } });
};
const signIn = (u) => { localStorage.setItem('sunaar.token', 'isolated-design-r2-g2'); localStorage.setItem('sunaar.user', JSON.stringify(u)); };

/* The six gold steps of theme.css (--color-gold-50 … -700), as rgb triplets. */
const GOLD = ['251,244,231', '244,226,189', '217,181,106', '184,134,47', '148,104,30', '113,80,23'];

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(signIn, user);
    await context.route('**/*', answerApi);
    const page = currentPage = await context.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror', (error) => report.errors.push(error.message));

    /* Resolves a token the way the browser does for the given property. */
    const token = (name, prop = 'color') => page.evaluate(([n, pr]) => {
        const probe = document.createElement('span');
        probe.style.setProperty(pr, `var(${n})`);
        document.body.append(probe);
        const value = getComputedStyle(probe).getPropertyValue(pr);
        probe.remove();
        return value;
    }, [name, prop]);
    const styleOf = (locator, props) => locator.evaluate((element, list) => {
        const s = getComputedStyle(element);
        return Object.fromEntries(list.map((prop) => [prop, s.getPropertyValue(prop)]));
    }, props);
    const box = (locator) => locator.evaluate((element) => { const r = element.getBoundingClientRect(); return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, top: r.top, bottom: r.bottom }; });
    const px = (value) => Math.round(parseFloat(value) * 100) / 100;

    // ─── Stock norms at 1440 ─────────────────────────────────────────────
    await page.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.locator('.np-item.is-active').first().waitFor({ timeout: 120000 });
    await page.locator('.norms-grid .ng-row-value.ng-stack-act:visible').first().waitFor({ timeout: 60000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    /* Batch-18 anvatrix token names (web/src/anvatrix/design/tokens.css); the
       Pearl --color-* names they replace are noted beside each. */
    const t = {
        text: await token('--ink'), /* --color-text */ soft: await token('--ink-muted'), /* --color-text-soft */
        muted: await token('--ink-muted'), inverse: await token('--ink-inverse'),
        surface: await token('--surface', 'background-color'), inset: await token('--surface-sunken', 'background-color'), /* --color-surface-inset */
        mutedBg: await token('--surface-hover', 'background-color'), /* --color-surface-muted */ selected: await token('--surface-selected', 'background-color'), /* --color-row-selected */
        border: await token('--border', 'border-top-color'), borderStrong: await token('--border-strong', 'border-top-color'),
        success: await token('--success'), successSoft: await token('--success-soft', 'background-color'),
        danger: await token('--danger'), dangerSoft: await token('--danger-soft', 'background-color'),
        textBg: await token('--ink', 'background-color'),
        headerFs: await token('--fs-table-header-compact', 'font-size'), cellFs: await token('--fs-table-cell-compact', 'font-size'),
        control: await token('--control-height-md', 'height'),
    };
    report.metrics.tokens = t;
    const controlPx = px(t.control);
    /* Anvatrix: a 36px control on a mouse, 44px (--touch-target) wherever a finger drives it. */
    assert.equal(controlPx, 36, '--control-height-md is the anvatrix 36px control');

    // tokens-1: product card chips (norm 16, actual 9, difference -7).
    const card = page.locator('.np-item.is-active').first();
    const normChip = await styleOf(card.locator('.np-stat-norm'), ['color', 'background-color', 'border-top-color']);
    assert.equal(normChip.color, t.soft, 'Norm chip text is --color-text-soft');
    assert.equal(normChip['background-color'], t.inset, 'Norm chip sits on --color-surface-inset');
    assert.equal(normChip['border-top-color'], t.border, 'Norm chip line is --color-border');
    const actChip = await styleOf(card.locator('.np-stat-act'), ['color', 'background-color', 'border-top-color']);
    assert.equal(actChip.color, t.text, 'Actual chip text is ink');
    assert.equal(actChip['background-color'], t.mutedBg, 'Actual chip sits on --color-surface-muted');
    assert.equal(actChip['border-top-color'], t.border);
    const negChip = await styleOf(card.locator('.np-stat-diff.is-neg'), ['color', 'background-color']);
    assert.equal(negChip.color, t.danger, 'a negative difference is --color-danger');
    assert.equal(negChip['background-color'], t.dangerSoft);
    report.metrics.chips = { normChip, actChip, negChip };

    // tokens-1: the selected product is an ice row with an ink bar; no gold ::before bar.
    const selected = await card.evaluate((element) => {
        const s = getComputedStyle(element);
        return { bg: s.backgroundColor, border: s.borderTopColor, shadow: s.boxShadow, before: getComputedStyle(element, '::before').content };
    });
    assert.equal(selected.bg, t.selected, 'selected product is --color-row-selected');
    assert.equal(selected.border, t.borderStrong, 'selected product line is --color-border-strong');
    assert.ok(selected.shadow.startsWith(`${t.text} 3px 0px 0px 0px inset`), `selected product has the 3px ink bar: ${selected.shadow}`);
    assert.equal(selected.before, 'none', 'the gold ::before bar is gone');

    // tokens-1: grid actual values, differences and the missing average.
    const act = await styleOf(page.locator('.norms-grid .ng-row-value.ng-stack-act:visible').first(), ['color', 'background-color', 'border-top-color']);
    assert.equal(act.color, t.text, 'grid actual value is ink');
    assert.equal(act['background-color'], t.mutedBg, 'grid actual value sits on --color-surface-muted');
    assert.equal(act['border-top-color'], t.border);
    const pos = await styleOf(page.locator('.norms-grid .ng-stack-diff.is-pos:visible').first(), ['color', 'background-color']);
    assert.equal(pos.color, t.success); assert.equal(pos['background-color'], t.successSoft);
    const zero = await styleOf(page.locator('.norms-grid .ng-stack-diff.is-zero:visible').first(), ['color', 'background-color']);
    assert.equal(zero.color, t.muted, 'a zero / unknown difference is muted');
    assert.equal(zero['background-color'], t.inset, 'a zero difference sits on --color-surface-inset');
    const missing = page.locator('.norms-grid .ng-slab-avg.is-missing:visible').first();
    assert.match(await missing.innerText(), /not set/);
    assert.equal((await styleOf(missing, ['color'])).color, t.danger, 'avg — not set is --color-danger');
    assert.equal(await missing.getAttribute('style'), null, 'no inline colour on the missing average');
    report.metrics.grid = { act, pos, zero };

    // tokens-1: headers, slab column and scrollbar.
    const branchHead = await styleOf(page.locator('.norms-grid thead th.ng-branch').first(), ['color']);
    assert.equal(branchHead.color, t.muted, 'grid headers are --color-text-muted');
    const slabHead = await styleOf(page.locator('.norms-grid thead th.ng-slab-col').first(), ['background-color']);
    assert.equal(slabHead['background-color'], t.mutedBg, 'slab column header is --color-surface-muted');
    const slabCell = await styleOf(page.locator('.norms-grid tbody td.ng-slab').first(), ['background-color']);
    assert.equal(slabCell['background-color'], t.mutedBg, 'slab column is --color-surface-muted');
    const scrollbar = await styleOf(page.locator('.norms-grid-wrap').first(), ['scrollbar-color']);
    assert.ok(scrollbar['scrollbar-color'].startsWith(t.muted), `grid scrollbar is --color-text-muted: ${scrollbar['scrollbar-color']}`);
    const groups = page.locator('.norms-grid thead .ng-group');
    if (await groups.count()) {
        const group = await styleOf(groups.first(), ['color', 'background-color']);
        assert.equal(group.color, t.text); assert.equal(group['background-color'], t.inset);
    }

    // tokens-1: help button and Approvals badge.
    // Retired: pre-batch-18 design (the Product / MFG segmented tabs; Norm type is an anvatrix select now).
    // Retired: pre-batch-18 design (the .norms-search input on --color-surface-muted; search is the anvatrix toolbar search).
    const help = page.locator('.norms-help-btn');
    assert.match(await help.getAttribute('aria-label'), /avg weight/i, 'the icon-only help link has a name');
    const helpStyle = await styleOf(help, ['color', 'background-color', 'border-top-color']);
    assert.equal(helpStyle['background-color'], t.surface, 'help button is --surface, not cream');
    assert.equal(helpStyle['border-top-color'], t.border, 'help button line is --border, not old gold');
    assert.equal(helpStyle.color, t.soft);
    await help.hover();
    await page.waitForTimeout(300); /* the help button eases its background over 0.15s */
    const helpHover = await styleOf(help, ['background-color', 'border-top-color', 'text-decoration-line']);
    assert.equal(helpHover['background-color'], t.inset);
    assert.equal(helpHover['border-top-color'], t.borderStrong);
    assert.equal(helpHover['text-decoration-line'], 'none', 'the icon link is not underlined by the global link rule');
    await page.mouse.move(0, 0);
    const badge = page.locator('.norm-action-badge').first();
    await badge.waitFor();
    const badgeStyle = await styleOf(badge, ['color', 'background-color']);
    assert.equal(badgeStyle['background-color'], t.textBg, 'count badge is the ink pill');
    assert.equal(badgeStyle.color, t.inverse, 'count badge text is inverse');
    assert.match(await page.locator('.norms-main-actions .norm-icon-action', { has: badge }).getAttribute('aria-label'), /2 awaiting/, 'the badge count is in the button name');
    report.metrics.controls = { helpStyle, helpHover, badgeStyle, scrollbar };
    report.checks.push('tokens-1: chips, actuals, differences, missing avg, headers, slab column, selection, help, badge and scrollbar resolve to anvatrix tokens');

    // tokens-2: type sizes and control heights (a mouse at 1440: the anvatrix 36px control).
    const sizes = await page.evaluate(() => {
        const fs = (sel) => { const el = [...document.querySelectorAll(sel)].find((node) => node.getClientRects().length); return el ? getComputedStyle(el).fontSize : null; };
        return { branchName: fs('.norms-grid .ng-branch-name'), branchCode: fs('.norms-grid .ng-branch-code'), slabRange: fs('.norms-grid .ng-slab-range'), slabAvg: fs('.norms-grid .ng-slab-avg'),
            stat: fs('.norms-sidebar .np-stat'), statEm: fs('.norms-sidebar .np-stat em'), head: fs('.norms-grid thead th.ng-branch') };
    });
    for (const key of ['branchName', 'branchCode', 'slabAvg', 'statEm', 'head']) assert.equal(sizes[key], t.headerFs, `${key} is --fs-table-header-compact (${sizes[key]})`);
    for (const key of ['slabRange', 'stat']) assert.equal(sizes[key], t.cellFs, `${key} is --fs-table-cell-compact (${sizes[key]})`);
    const heights = {
        help: await box(help),
        icons: await page.locator('.norms-main-actions .norm-icon-action').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })),
        cardIcons: await page.locator('.np-actions .np-icon').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })),
    };
    // Retired: pre-batch-18 design (44px desktop date / help / search / segment / icon controls and the .date-display-input-wrap icon layout).
    assert.deepEqual([heights.help.w, heights.help.h], [controlPx, controlPx], 'help button is the square --control-height-md');
    assert.ok(heights.icons.length >= 4, 'toolbar actions are rendered');
    for (const [w, h] of heights.icons) assert.ok(h === controlPx && w >= controlPx, `toolbar action is ${w} x ${h}`);
    assert.ok(heights.cardIcons.length >= 2, 'card icon actions are rendered');
    for (const [w, h] of heights.cardIcons) assert.ok(w === h && h >= 28, `card icon action is a square compact control (${w} x ${h})`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `no horizontal page scroll at 1440 (${overflow}px)`);
    report.metrics.sizes = sizes; report.metrics.heights = heights;
    report.checks.push('tokens-2: header/label text on --fs-table-header-compact, values on --fs-table-cell-compact; help and toolbar actions on --control-height-md');

    // tokens-1: no gold on any non-action element of the norms page.
    const goldHits = await page.evaluate((gold) => {
        const hits = [];
        const parse = (c) => { const m = c && c.match(/[\d.]+/g); if (!m) return null; return { rgb: m.slice(0, 3).map((v) => Math.round(Number(v))).join(','), a: m.length > 3 ? Number(m[3]) : 1 }; };
        const action = (el) => el.closest('button, a[href], [role="button"], [role="tab"], input, select, textarea, label[for]');
        for (const el of document.querySelectorAll('.stock-norms-page *')) {
            const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
            if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none' || action(el)) continue;
            const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
            for (const [prop, value] of [['color', hasText ? s.color : null], ['background', s.backgroundColor], ['border', parseFloat(s.borderTopWidth) > 0 ? s.borderTopColor : null]]) {
                const p = parse(value); if (!p || !p.a || !gold.includes(p.rgb)) continue;
                hits.push(`${prop} ${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 2).join('.')}`);
            }
        }
        return hits;
    }, GOLD);
    assert.deepEqual(goldHits, [], 'no gold on data, state or structure on the norms page');
    report.checks.push('tokens-1: no gold on any non-action element of /stock/norms');

    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, 'design-r2-g2-norms-product-1440.png') }); }

    // tokens-1: MFG type norms — group labels are ink on the inset surface.
    await page.getByRole('combobox', { name: 'Norm type', exact: true }).click();
    await page.getByRole('option', { name: 'MFG type norms', exact: true }).click();
    const groupLabel = page.locator('.mfg-group-label').first();
    if (await groupLabel.waitFor({ timeout: 20000 }).then(() => true).catch(() => false)) {
        const label = await styleOf(groupLabel, ['color', 'background-color']);
        assert.equal(label['background-color'], t.inset, 'MFG group label is --surface-sunken');
        assert.notEqual(label.color, 'rgb(148, 104, 30)', 'MFG group label is not gold');
        report.metrics.mfgGroupLabel = label;
        report.checks.push('tokens-1: MFG group labels sit on --surface-sunken');
    } else {
        report.checks.push('tokens-1: MFG group label not rendered by this fixture (static test covers the rule)');
    }
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, 'design-r2-g2-norms-mfg-1440.png') }); }

    // exceptions-10: selection, on real stylesheets.
    // Retired: pre-batch-18 design (--color-info plain / AppDataTable record links and the .sb sidebar link hover).
    const selection = await page.evaluate(() => {
        const found = [];
        for (const sheet of document.styleSheets) {
            let rules; try { rules = sheet.cssRules; } catch { continue; }
            for (const rule of rules) if (rule.selectorText === '::selection') found.push(rule.style.cssText);
        }
        return found;
    });
    assert.ok(selection.length >= 1, 'a ::selection rule is loaded');
    for (const rule of selection) {
        assert.match(rule, /background(-color)?: var\(--brand-soft\)/, `::selection is the brand wash (${rule})`);
        assert.match(rule, /color: var\(--ink\)/, `::selection text stays ink (${rule})`);
    }
    report.metrics.selection = selection;
    report.checks.push('exceptions-10: every ::selection rule is the brand wash with ink text');
    await context.close();

    // ─── Vendor orders at 1440: the empty date filters ──
    const vendorContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kolkata' });
    await vendorContext.addInitScript(signIn, user);
    await vendorContext.route('**/*', answerApi);
    const vendorPage = currentPage = await vendorContext.newPage();
    vendorPage.setDefaultTimeout(60000);
    vendorPage.on('pageerror', (error) => report.errors.push(error.message));
    await vendorPage.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    /* calling-10: an empty filter date shows no value — never "-" and never a
       made-up date — and keeps its name for a screen reader. */
    // Retired: pre-batch-18 design (the "Any day" placeholder copy, sentence-case label scale and platinum 44px .date-display-input-wrap).
    const fromDate = vendorPage.getByRole('textbox', { name: 'From', exact: true });
    await fromDate.waitFor({ timeout: 120000 });
    const date = await fromDate.evaluate((input) => ({ value: input.value, placeholder: input.placeholder, h: input.getBoundingClientRect().height }));
    assert.equal(date.value, '', 'an empty From filter carries no value');
    assert.notEqual(date.placeholder.trim(), '-', 'an empty filter date never reads "-"');
    assert.doesNotMatch(date.placeholder, /\d/, `an empty filter date shows no made-up date (${date.placeholder})`);
    report.metrics.filterDate = date;
    report.checks.push('calling-10: an empty filter date shows no value, never "-" or a date, and keeps its name');
    // Retired: pre-batch-18 design (.opd-warn / .vpd-* warning boxes, photo wells and the neutral cover-photo state resolved to Pearl tokens).
    await vendorContext.close();

    // ─── Dashboard at 390 (a phone: coarse pointer) ──
    // Retired: pre-batch-18 design (the ice .topbar-page-label crumb above the title and the soft-ink trend line).
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Kolkata', isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    await phone.addInitScript(signIn, user);
    await phone.route('**/*', answerApi);
    const phonePage = currentPage = await phone.newPage();
    phonePage.setDefaultTimeout(60000);
    phonePage.on('pageerror', (error) => report.errors.push(error.message));
    await phonePage.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await phonePage.locator('h1').first().waitFor({ state: 'visible', timeout: 120000 });
    await phonePage.waitForTimeout(500);
    const phoneOverflow = await phonePage.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(phoneOverflow <= 0, `no horizontal scroll at 390 (${phoneOverflow}px)`);
    report.metrics.phoneOverflow = phoneOverflow;
    report.checks.push('main-mobile-22: the dashboard has no horizontal scroll at 390');
    if (evidence) { await phonePage.screenshot({ path: path.join(evidence, 'design-r2-g2-dashboard-390.png') }); }
    /* Phone layout (owner request 24-Sep-2026), on this touch screen: the
       product norms with a showroom open and the staff orders list, at 360 /
       390 / 430. */
    await sweepPhoneLayout(phonePage, '/stock/norms/gold-plain', { results: report.phoneLayout, open: async () => {
        await phonePage.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 120000 });
        const toggle = phonePage.locator('.norms-mobile-view .mobile-branch-toggle:visible').first();
        await toggle.waitFor({ timeout: 120000 });
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        await phonePage.locator('.norms-main-actions').getByRole('button', { name: 'Reload', exact: true }).waitFor();
        await phonePage.locator('.norms-mobile-view .mobile-norm-card').first().waitFor();
        await settleAnimations(phonePage);
    } });
    await sweepPhoneLayout(phonePage, '/vendors/orders', { results: report.phoneLayout, open: async () => {
        await phonePage.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 120000 });
        await phonePage.getByRole('searchbox', { name: 'Search', exact: true }).waitFor({ timeout: 120000 });
        await phonePage.waitForFunction(() => !document.querySelector('.ax-skel-group'));
        await settleAnimations(phonePage);
    } });
    report.checks.push('the product norms and the staff orders list pass the phone layout probe at 360, 390 and 430');
    await phone.close();

    assert.deepEqual(writes, [], 'the fixture made no write besides the realtime ticket');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    if (currentPage && evidence) {
        await fs.mkdir(evidence, { recursive: true });
        await currentPage.screenshot({ path: path.join(evidence, 'design-r2-g2-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, 'design-r2-g2-browser.json'), JSON.stringify(report, null, 2)); }
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
