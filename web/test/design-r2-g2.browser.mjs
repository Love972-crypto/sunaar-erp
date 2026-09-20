import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));

/* DESIGN-R2-G2 rendered checks (approved design canvas token deviations).
   Every /api call is answered here with synthetic data; any other origin is
   aborted, and the only write allowed is the shell's realtime ticket
   (answerLiveEvents). Computed styles are compared with the browser's own
   resolution of each theme token, so a literal colour that happens to look
   close still fails.
     - tokens-1: stock norms product chips, grid actuals / differences, slab
       column, headers, selected product, Product / MFG segment, help button,
       product search, Approvals count badge, missing-avg marker, scrollbar;
       no gold on any non-action element of the page
     - tokens-2: grid text on the compact table type tokens; every norms
       toolbar control and the card icon actions are 44px
     - tokens-13 / exceptions-10: plain links and AppDataTable record links
       read info blue and underline on hover; one ice ::selection rule
     - calling-10: the shared date control in a filter bar — sentence-case
       label on the shared --fs-label scale, icon LEADING the value inside the
       44px field (responsive-system.css must not win back space-between),
       muted "Any day" placeholder
     - tokens-11: the vendor warning boxes, photo badge and the neutral
       cover-photo state resolve to tokens
     - main-mobile-22 / 25: the phone topbar keeps the ice crumb above the
       title; the trend line (when drawn) is soft ink
   The report is written only when SUNAAR_QA_EVIDENCE_DIR names a directory. */
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5463';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
clearStaleFailure(evidence, 'design-r2-g2-failure.png');
const report = { fixtureOnly: true, checks: [], metrics: {}, errors: [] };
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
    const t = {
        text: await token('--color-text'), soft: await token('--color-text-soft'), muted: await token('--color-text-muted'), inverse: await token('--color-text-inverse'),
        surface: await token('--color-surface', 'background-color'), inset: await token('--color-surface-inset', 'background-color'),
        mutedBg: await token('--color-surface-muted', 'background-color'), selected: await token('--color-row-selected', 'background-color'),
        border: await token('--color-border', 'border-top-color'), borderStrong: await token('--color-border-strong', 'border-top-color'),
        success: await token('--color-success'), successSoft: await token('--color-success-soft', 'background-color'),
        danger: await token('--color-danger'), dangerSoft: await token('--color-danger-soft', 'background-color'),
        textBg: await token('--color-text', 'background-color'),
        headerFs: await token('--fs-table-header-compact', 'font-size'), cellFs: await token('--fs-table-cell-compact', 'font-size'),
        control: await token('--control-height-md', 'height'),
    };
    report.metrics.tokens = t;
    const controlPx = px(t.control);
    assert.equal(controlPx, 44, '--control-height-md is 44px');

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

    // tokens-1: Product / MFG segment, help button, product search, Approvals badge.
    const activeTab = page.locator('.norm-type-tab.is-active').first();
    const seg = await styleOf(activeTab, ['color', 'background-color', 'border-top-color']);
    assert.equal(seg.color, t.text, 'the selected segment text is ink');
    assert.equal(seg['background-color'], t.surface, 'the selected segment is a white chip');
    assert.equal(seg['border-top-color'], t.border);
    assert.equal((await styleOf(page.locator('.norm-type-tabs').first(), ['background-color']))['background-color'], t.inset, 'segment track is --color-surface-inset');
    const help = page.locator('.norms-help-btn');
    const helpStyle = await styleOf(help, ['color', 'background-color', 'border-top-color']);
    assert.equal(helpStyle['background-color'], t.surface, 'help button is --color-surface, not cream');
    assert.equal(helpStyle['border-top-color'], t.border, 'help button line is --color-border, not old gold');
    assert.equal(helpStyle.color, t.soft);
    await help.hover();
    await page.waitForTimeout(300); /* the help button eases its background over 0.15s */
    const helpHover = await styleOf(help, ['background-color', 'border-top-color', 'text-decoration-line']);
    assert.equal(helpHover['background-color'], t.inset);
    assert.equal(helpHover['border-top-color'], t.borderStrong);
    assert.equal(helpHover['text-decoration-line'], 'none', 'the icon link is not underlined by the global link rule');
    await page.mouse.move(0, 0);
    const search = page.locator('.norms-search input').first();
    const searchStyle = await styleOf(search, ['border-top-color', 'background-color']);
    assert.equal(searchStyle['border-top-color'], t.border, 'product search line is --color-border');
    assert.equal(searchStyle['background-color'], t.mutedBg, 'product search sits on --color-surface-muted');
    const badge = page.locator('.norm-action-badge').first();
    await badge.waitFor();
    const badgeStyle = await styleOf(badge, ['color', 'background-color']);
    assert.equal(badgeStyle['background-color'], t.textBg, 'count badge is the ink pill');
    assert.equal(badgeStyle.color, t.inverse, 'count badge text is inverse');
    report.metrics.controls = { seg, helpStyle, helpHover, searchStyle, badgeStyle, scrollbar };
    report.checks.push('tokens-1: chips, actuals, differences, missing avg, headers, slab column, selection, segment, help, search, badge and scrollbar resolve to Pearl tokens');

    // tokens-2: type sizes and 44px controls.
    const sizes = await page.evaluate(() => {
        const fs = (sel) => { const el = [...document.querySelectorAll(sel)].find((node) => node.getClientRects().length); return el ? getComputedStyle(el).fontSize : null; };
        return { branchName: fs('.norms-grid .ng-branch-name'), branchCode: fs('.norms-grid .ng-branch-code'), slabRange: fs('.norms-grid .ng-slab-range'), slabAvg: fs('.norms-grid .ng-slab-avg'),
            stat: fs('.norms-sidebar .np-stat'), statEm: fs('.norms-sidebar .np-stat em'), head: fs('.norms-grid thead th.ng-branch') };
    });
    for (const key of ['branchName', 'branchCode', 'slabAvg', 'statEm', 'head']) assert.equal(sizes[key], t.headerFs, `${key} is --fs-table-header-compact (${sizes[key]})`);
    for (const key of ['slabRange', 'stat']) assert.equal(sizes[key], t.cellFs, `${key} is --fs-table-cell-compact (${sizes[key]})`);
    const heights = {
        date: await box(page.locator('.norms-main-actions .date-display-input-wrap').first()),
        help: await box(help),
        search: await box(search),
        tabs: await page.locator('.norm-type-tab').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height))),
        icons: await page.locator('.norms-main-actions .norm-icon-action').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })),
        cardIcons: await page.locator('.np-actions .np-icon').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })),
    };
    assert.equal(heights.date.h, 44, `toolbar date field is ${heights.date.h}px`);
    /* Same cascade trap as the filter-bar date: the icon leads and the value
       follows it, with no dead gutter from the retired ::after glyph. */
    const normsDateLayout = await page.locator('.norms-main-actions .date-display-input-wrap').first().evaluate((wrap) => {
        const icon = wrap.querySelector('svg.date-display-input-wrap__icon'); const value = wrap.querySelector('.date-display-value');
        const s = getComputedStyle(wrap); const ir = icon.getBoundingClientRect(); const vr = value.getBoundingClientRect();
        return { justify: s.justifyContent, iconGap: vr.left - ir.right, padRight: s.paddingRight };
    });
    assert.equal(normsDateLayout.justify, 'flex-start', 'the norms toolbar date keeps the .ctl layout');
    assert.ok(normsDateLayout.iconGap <= 10, `the norms date value starts right after the icon (${Math.round(normsDateLayout.iconGap)}px gap)`);
    assert.ok(parseFloat(normsDateLayout.padRight) <= 12, `no 30px glyph gutter on the norms date field (${normsDateLayout.padRight})`);
    report.metrics.normsDateLayout = normsDateLayout;
    assert.deepEqual([heights.help.w, heights.help.h], [44, 44], 'help button is 44 x 44');
    assert.equal(heights.search.h, 44, `product search is ${heights.search.h}px`);
    for (const h of heights.tabs) assert.equal(h, 44, `Product / MFG segment is ${h}px`);
    assert.ok(heights.icons.length >= 4, 'toolbar icon actions are rendered');
    for (const [w, h] of heights.icons) assert.deepEqual([w, h], [44, 44], `toolbar icon action is ${w} x ${h}`);
    assert.ok(heights.cardIcons.length >= 2, 'card icon actions are rendered');
    for (const [w, h] of heights.cardIcons) assert.deepEqual([w, h], [44, 44], `card icon action is ${w} x ${h}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `no horizontal page scroll at 1440 (${overflow}px)`);
    report.metrics.sizes = sizes; report.metrics.heights = heights;
    report.checks.push('tokens-2: header/label text on --fs-table-header-compact, values on --fs-table-cell-compact; date, help, search, segments and icon actions are 44px');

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

    // tokens-1: MFG Type Norms — group labels are ink on the inset surface.
    await page.locator('.norm-type-tab', { hasText: 'MFG Type Norms' }).click();
    const groupLabel = page.locator('.mfg-group-label').first();
    if (await groupLabel.waitFor({ timeout: 20000 }).then(() => true).catch(() => false)) {
        const label = await styleOf(groupLabel, ['color', 'background-color']);
        assert.equal(label['background-color'], t.inset, 'MFG group label is --color-surface-inset');
        assert.notEqual(label.color, 'rgb(148, 104, 30)', 'MFG group label is not gold');
        report.metrics.mfgGroupLabel = label;
        report.checks.push('tokens-1: MFG group labels sit on --color-surface-inset');
    } else {
        report.checks.push('tokens-1: MFG group label not rendered by this fixture (static test covers the rule)');
    }
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, 'design-r2-g2-norms-mfg-1440.png') }); }

    // tokens-13 / exceptions-10: links and selection, on real stylesheets.
    const links = await page.evaluate(() => {
        const host = document.createElement('div');
        host.id = 'r2g2-links';
        host.innerHTML = '<a href="#plain" id="r2g2-plain">Open full timeline</a>'
            + '<div class="app-data-table"><table class="app-data-table__table"><tbody><tr><td><a href="#vo" class="r2g2-record">VO-26-00733</a>'
            + '<a href="#btn" class="app-button app-button--primary app-button--sm"><span class="app-button__label">Open</span></a></td></tr></tbody></table></div>';
        document.body.prepend(host);
        const s = (sel) => getComputedStyle(host.querySelector(sel));
        let selection = [];
        for (const sheet of document.styleSheets) {
            let rules; try { rules = sheet.cssRules; } catch { continue; }
            for (const rule of rules) if (rule.selectorText === '::selection') selection.push(rule.style.cssText);
        }
        return { plain: s('#r2g2-plain').color, plainLine: s('#r2g2-plain').textDecorationLine, record: s('.r2g2-record').color, button: s('.app-button').color, selection };
    });
    const info = await token('--color-info');
    assert.equal(links.plain, info, 'a plain link is --color-info, not gold');
    assert.equal(links.plainLine, 'none', 'no underline at rest');
    assert.equal(links.record, info, 'an AppDataTable record link is --color-info');
    assert.notEqual(links.button, info, 'a link-styled AppButton keeps its own colour');
    assert.equal(links.selection.length, 1, `one ::selection rule (${links.selection.join(' | ')})`);
    assert.match(links.selection[0], /background(-color)?: var\(--color-provenance-soft\)/);
    assert.match(links.selection[0], /color: var\(--color-text\)/);
    await page.locator('#r2g2-links .r2g2-record').hover();
    const recordHover = await styleOf(page.locator('#r2g2-links .r2g2-record'), ['color', 'text-decoration-line']);
    assert.equal(recordHover.color, info); assert.equal(recordHover['text-decoration-line'], 'underline', 'record links underline on hover');
    await page.locator('#r2g2-plain').hover();
    assert.equal((await styleOf(page.locator('#r2g2-plain'), ['text-decoration-line']))['text-decoration-line'], 'underline', 'plain links underline on hover');
    const navLink = page.locator('.sb .sb-link, .sb .sb-sublink').first();
    await navLink.hover();
    assert.equal((await styleOf(navLink, ['text-decoration-line']))['text-decoration-line'], 'none', 'sidebar links never gain an underline');
    await page.evaluate(() => document.getElementById('r2g2-links')?.remove());
    report.metrics.links = { ...links, recordHover };
    report.checks.push('tokens-13 / exceptions-10: plain and table record links are info blue, underline on hover; one ice ::selection rule');
    await context.close();

    // ─── Vendor orders at 1440: shared date control in a filter bar + vendor warning classes ──
    const vendorContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kolkata' });
    await vendorContext.addInitScript(signIn, user);
    await vendorContext.route('**/*', answerApi);
    const vendorPage = currentPage = await vendorContext.newPage();
    vendorPage.setDefaultTimeout(60000);
    vendorPage.on('pageerror', (error) => report.errors.push(error.message));
    await vendorPage.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    const filterDate = vendorPage.locator('.app-filter-bar__desktop .date-display-field').first();
    await filterDate.waitFor({ timeout: 120000 });
    const date = await filterDate.evaluate((field) => {
        const wrap = field.querySelector('.date-display-input-wrap');
        const label = field.querySelector('.date-display-field__label');
        const value = field.querySelector('.date-display-value');
        const icon = wrap.querySelector('svg.date-display-input-wrap__icon');
        const ws = getComputedStyle(wrap); const ls = label ? getComputedStyle(label) : null; const vs = getComputedStyle(value);
        const r = wrap.getBoundingClientRect(); const ir = icon?.getBoundingClientRect(); const vr = value.getBoundingClientRect();
        return { h: r.height, bg: ws.backgroundColor, border: ws.borderTopColor, after: getComputedStyle(wrap, '::after').content,
            labelText: label?.textContent.trim(), labelTransform: ls?.textTransform, labelSpacing: ls?.letterSpacing, labelIcon: Boolean(label?.querySelector('svg')),
            labelFs: ls?.fontSize, siblingLabelFs: (() => { const bar = field.closest('.app-filter-bar'); const other = [...(bar?.querySelectorAll('.app-field__label') || [])]
                .find((el) => !el.classList.contains('date-display-field__label') && el.getClientRects().length); return other ? getComputedStyle(other).fontSize : null; })(),
            value: value.textContent.trim(), valueColor: vs.color, placeholder: value.classList.contains('is-placeholder'),
            justify: ws.justifyContent, iconGap: vr.left - ir.right, valueRightGap: r.right - vr.right,
            iconInside: Boolean(ir && ir.left >= r.left && ir.right <= r.right && ir.top >= r.top && ir.bottom <= r.bottom), aria: wrap.getAttribute('aria-label') };
    });
    const vt = { muted: await vendorPage.evaluate(() => { const p = document.createElement('span'); p.style.color = 'var(--color-text-muted)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; }) };
    assert.equal(date.h, 44, `filter date field is ${date.h}px (was 46)`);
    assert.equal(date.bg, t.mutedBg, 'date field surface is --color-surface-muted');
    assert.equal(date.border, t.border, 'date field line is --color-border');
    assert.equal(date.after, 'none', 'no CSS-drawn glyph');
    assert.ok(date.iconInside, 'the calendar icon sits inside the field');
    /* The canvas .ctl: icon, then the value right next to it. responsive-system.css
       loads after globals.css and sets justify-content: space-between on the bare
       class, which would strand the value at the far right edge — so assert the
       resolved layout, not just that the glyph is somewhere inside the box. */
    assert.equal(date.justify, 'flex-start', 'the wrap is not left on space-between by the later sheet');
    assert.ok(date.iconGap <= 10, `the value starts right after the icon (${Math.round(date.iconGap)}px gap)`);
    assert.ok(date.valueRightGap > 20, `the value is left-aligned, not thrown against the right edge (${Math.round(date.valueRightGap)}px of slack)`);
    assert.equal(date.labelTransform, 'none', 'the label is sentence case, not tiny uppercase');
    assert.equal(date.labelSpacing, 'normal', 'the label has no wide tracking');
    assert.equal(date.labelIcon, false, 'no leading icon in the label');
    assert.equal(date.labelFs, date.siblingLabelFs, `the date label matches its sibling filter labels (${date.labelFs} vs ${date.siblingLabelFs})`);
    assert.equal(date.value, 'Any day', 'an empty filter date reads "Any day", never "-"');
    assert.ok(date.placeholder, 'the empty value is marked as a placeholder');
    assert.equal(date.valueColor, vt.muted, 'the placeholder is muted');
    assert.match(date.aria, /: Any day$/);
    report.metrics.filterDate = date;
    report.checks.push('calling-10: filter date field is the 44px Pearl field, sentence-case label on the shared --fs-label scale, icon leading with the value beside it (not space-between), muted "Any day" placeholder');

    const vendorStyles = await vendorPage.evaluate(() => {
        const host = document.createElement('div');
        host.innerHTML = '<div class="opd-warn" role="status"><strong>2 items changed since this was raised</strong><ul><li>Ring — sold out</li></ul><span>Approve anyway, or reject with a reason.</span></div>'
            + '<div class="vpd-warn">Your account has no categories</div><div style="position:relative;width:80px;height:80px"><button type="button" class="vpd-photo-remove">x</button></div>'
            + '<div class="vpd-photo-main" style="width:80px"></div><dl><dt class="vpd-detail-grid__label">Net weight</dt><dd class="vpd-detail-grid__value">4.620 g</dd></dl>'
            + '<div style="position:relative;width:64px;height:64px"><button type="button" class="vpd-thumb is-primary"></button><span class="vpd-thumb-cover">Cover</span></div>';
        document.body.append(host);
        const tok = (v, prop = 'color') => { const p = document.createElement('span'); p.style.setProperty(prop, v); host.append(p); const c = getComputedStyle(p).getPropertyValue(prop); p.remove(); return c; };
        const s = (sel) => getComputedStyle(host.querySelector(sel));
        const out = {
            warnBg: s('.opd-warn').backgroundColor, warnText: s('.opd-warn').color, warnHead: s('.opd-warn strong').color, warnSpan: s('.opd-warn > span').color,
            vpdBg: s('.vpd-warn').backgroundColor, removeBg: s('.vpd-photo-remove').backgroundColor, removeText: s('.vpd-photo-remove').color,
            wellBg: s('.vpd-photo-main').backgroundColor, dt: s('.vpd-detail-grid__label').color, dd: s('.vpd-detail-grid__value').color,
            coverBorder: s('.vpd-thumb.is-primary').borderTopColor, coverRing: s('.vpd-thumb.is-primary').boxShadow, coverBadge: s('.vpd-thumb-cover').color,
            want: { warnBg: tok('var(--color-warning-soft)', 'background-color'), text: tok('var(--color-text)'), warning: tok('var(--color-warning)'), soft: tok('var(--color-text-soft)'),
                removeBg: tok('color-mix(in srgb, var(--color-neutral-950) 85%, transparent)', 'background-color'), inverse: tok('var(--color-text-inverse)'),
                inset: tok('var(--color-surface-inset)', 'background-color'), muted: tok('var(--color-text-muted)'),
                borderStrong: tok('var(--color-border-strong)'), selected: tok('var(--color-row-selected)'), gold: tok('var(--color-accent)') },
        };
        host.remove();
        return out;
    });
    const w = vendorStyles.want;
    assert.equal(vendorStyles.warnBg, w.warnBg, '.opd-warn is --color-warning-soft');
    assert.equal(vendorStyles.warnText, w.text); assert.equal(vendorStyles.warnHead, w.warning); assert.equal(vendorStyles.warnSpan, w.soft);
    assert.equal(vendorStyles.vpdBg, w.warnBg, 'vendor drawer warning box is --color-warning-soft, not Tailwind amber');
    assert.equal(vendorStyles.removeBg, w.removeBg); assert.equal(vendorStyles.removeText, w.inverse);
    assert.equal(vendorStyles.wellBg, w.inset, 'photo well is --color-surface-inset, not lavender grey');
    assert.equal(vendorStyles.dt, w.muted); assert.equal(vendorStyles.dd, w.text);
    /* The cover photo is a state, so it wears the neutral selection pair and a
       worded badge — gold stays reserved for actions. */
    assert.equal(vendorStyles.coverBorder, w.borderStrong, 'the cover thumb line is --color-border-strong, not gold');
    assert.notEqual(vendorStyles.coverBorder, w.gold);
    assert.ok(vendorStyles.coverRing.includes(w.selected), `the cover ring is --color-row-selected (${vendorStyles.coverRing})`);
    assert.equal(vendorStyles.coverBadge, w.inverse, 'the "Cover" badge text is --color-text-inverse');
    report.metrics.vendor = vendorStyles;
    report.checks.push('tokens-11: vendor warning boxes, photo wells, remove badge, detail grid and the neutral cover-photo state resolve to tokens');
    await vendorContext.close();

    // ─── Dashboard at 390: ice crumb above the title; trend line is soft ink ──
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Kolkata', isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    await phone.addInitScript(signIn, user);
    await phone.route('**/*', answerApi);
    const phonePage = currentPage = await phone.newPage();
    phonePage.setDefaultTimeout(60000);
    phonePage.on('pageerror', (error) => report.errors.push(error.message));
    await phonePage.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    const crumb = phonePage.locator('.topbar-page-label').first();
    await crumb.waitFor({ state: 'visible', timeout: 120000 });
    const top = await phonePage.evaluate(() => {
        const label = document.querySelector('.topbar-page-label'); const title = document.querySelector('.topbar-page-title');
        const tok = (v, prop) => { const p = document.createElement('span'); p.style.setProperty(prop, v); document.body.append(p); const c = getComputedStyle(p).getPropertyValue(prop); p.remove(); return c; };
        const ls = getComputedStyle(label); const lr = label.getBoundingClientRect(); const tr = title?.getBoundingClientRect();
        return { text: label.textContent.trim(), color: ls.color, bg: ls.backgroundColor, fontSize: ls.fontSize, labelBottom: lr.bottom, titleTop: tr?.top,
            want: { color: tok('var(--color-provenance)', 'color'), bg: tok('var(--color-provenance-soft)', 'background-color'), fs: tok('var(--fs-3xs)', 'font-size') },
            overflow: document.documentElement.scrollWidth - innerWidth };
    });
    assert.ok(top.text.length > 0, 'the crumb has text');
    assert.equal(top.color, top.want.color, 'crumb is the ice provenance colour');
    assert.equal(top.bg, top.want.bg, 'crumb sits on --color-provenance-soft');
    assert.equal(top.fontSize, top.want.fs, 'crumb is --fs-3xs');
    assert.ok(top.titleTop == null || top.labelBottom <= top.titleTop + 1, `crumb sits above the title (${top.labelBottom} vs ${top.titleTop})`);
    assert.ok(top.overflow <= 0, `no horizontal scroll at 390 (${top.overflow}px)`);
    report.metrics.phoneTopbar = top;
    report.checks.push(`main-mobile-22: the ice "${top.text}" crumb stays visible above the title at 390`);
    const trend = phonePage.locator('[data-trend-line="true"]').first();
    if (await trend.count()) {
        const stroke = await trend.evaluate((el) => getComputedStyle(el).stroke);
        const soft = await phonePage.evaluate(() => { const p = document.createElement('span'); p.style.color = 'var(--color-text-soft)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; });
        assert.equal(stroke, soft, 'the trend line is --color-text-soft, not gold');
        report.checks.push('main-mobile-25: the trend line is soft ink');
    } else {
        report.checks.push('main-mobile-25: no trend line drawn with empty fixture data (static test covers the SVG)');
    }
    if (evidence) { await phonePage.screenshot({ path: path.join(evidence, 'design-r2-g2-dashboard-390.png') }); }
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
