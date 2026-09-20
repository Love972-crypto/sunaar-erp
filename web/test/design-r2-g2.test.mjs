/* DESIGN-R2-G2: approved-canvas token deviations fixed in the stock norms
 * matrix, the shared data marks (trend line, share bars, method dots, CRM
 * tones), the vendor drawers, the global link / selection rules, the phone
 * topbar crumb and the shared date control. Reads source files only; nothing
 * is written to disk.
 *   node --test web/test/design-r2-g2.test.mjs
 * The rendered twin (computed colours, sizes and heights in a real browser)
 * is web/test/design-r2-g2.browser.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** Declarations of every rule whose selector list is exactly `selector`, joined. */
const rules = (css, selector) => {
    const found = [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};
const lastRule = (css, selector) => {
    const found = [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    assert.ok(found.length, `rule ${selector} exists`);
    return found[found.length - 1];
};

const globals = read('src/styles/globals.css');
const shared = read('src/components/shared/shared.css');
const stock = read('src/styles/stock-pages.css');
const vendorsCss = read('src/styles/vendors-pages.css');
const stockNorms = read('src/pages/stock/StockNorms.jsx');
const cadence = read('src/components/sales/SalesCadenceParts.jsx');
const payments = read('src/pages/payments/PaymentMethodPage.jsx');
const crmShared = read('src/pages/crm/components/CrmShared.jsx');
const crmDashboard = read('src/pages/crm/CrmDashboard.jsx');
const notifier = read('src/realtime/GlobalEventNotifier.jsx');
const peek = read('src/components/vendor/OrderPeekDrawer.jsx');
const myProducts = read('src/pages/vendors/VendorMyProducts.jsx');
const review = read('src/pages/vendors/VendorProductReview.jsx');
const dateField = read('src/components/ui/DateDisplayField.jsx');

/* Old-palette literals the norms audit found at runtime. */
const OLD_NORM_LITERALS = [/#5a3f17/i, /#1f4863/i, /#7a1f18/i, /#173f5f/i, /#1f587f/i, /rgba\(141,\s*101,\s*40/, /rgba\(39,\s*90,\s*130/,
    /rgba\(255,\s*247,\s*224/, /rgba\(39,\s*32,\s*24,\s*0?\.06\)/];

test('D-tokens-1: stock norms chips, actuals and differences are on Pearl tokens', () => {
    const norm = rules(globals, '.stock-norms-page .np-stat-norm');
    assert.match(norm, /background:\s*var\(--color-surface-inset\)/);
    assert.match(norm, /color:\s*var\(--color-text-soft\)/);
    assert.match(norm, /border-color:\s*var\(--color-border\)/);
    const act = rules(globals, '.stock-norms-page .np-stat-act');
    assert.match(act, /background:\s*var\(--color-surface-muted\)/);
    assert.match(act, /color:\s*var\(--color-text\)/);
    for (const [state, fg, bg] of [['is-pos', 'success', 'success-soft'], ['is-neg', 'danger', 'danger-soft'], ['is-zero', 'text-muted', 'surface-inset']]) {
        for (const css of [rules(globals, `.stock-norms-page .np-stat-diff.${state}`), rules(globals, `.stock-norms-page .ng-stack-diff.${state}`),
            rules(globals, `.stock-norms-page .ng-totals-row .ng-stack-diff.${state}`), rules(globals, `.ng-stack .ng-stack-diff.${state}`),
            rules(shared, `.stock-matrix-page .np-stat-diff.${state}`), rules(shared, `.stock-matrix-page .ng-stack-2col .ng-row-value.ng-stack-diff.${state}`)]) {
            assert.match(css, new RegExp(`color:\\s*var\\(--color-${fg}\\)`), `${state} text is --color-${fg}`);
            assert.match(css, new RegExp(`background:\\s*var\\(--color-${bg}\\)`), `${state} surface is --color-${bg}`);
        }
    }
    for (const css of [rules(globals, '.ng-stack .ng-stack-act'), rules(globals, '.stock-norms-page .ng-stack-act'),
        rules(globals, '.stock-norms-page .ng-totals-row .ng-stack-act'), rules(shared, '.stock-matrix-page .ng-stack-2col .ng-row-value.ng-stack-act'),
        rules(stock, '.stx .ng-stack .ng-stack-act')]) {
        assert.match(css, /color:\s*var\(--color-text\)/, 'actual values are ink');
        assert.match(css, /background:\s*var\(--color-surface-muted\)/, 'actual values sit on the muted surface');
    }
    const help = rules(globals, '.norms-help-btn');
    assert.match(help, /background:\s*var\(--color-surface\)/);
    assert.match(help, /border:\s*var\(--app-border-width\) solid var\(--color-border\)/);
    assert.match(help, /color:\s*var\(--color-text-soft\)/);
    const helpHover = rules(globals, '.norms-help-btn:hover');
    assert.match(helpHover, /background:\s*var\(--color-surface-inset\)/);
    assert.match(helpHover, /border-color:\s*var\(--color-border-strong\)/);
    const search = rules(globals, '.stock-norms-page .norms-search input');
    assert.match(search, /border:\s*var\(--app-border-width\) solid var\(--color-border\)/);
    assert.match(search, /background:\s*var\(--color-surface-muted\)/);
    for (const css of [globals, shared, stock]) {
        const source = code(css);
        const normsBlock = source.split('\n').filter((line) => /np-stat|ng-stack|norms-help|norms-search|norm-type-tab|np-item|ng-slab|ng-group|ng-turn|mfg-group-label|norm-action-badge/.test(line)).join('\n');
        for (const literal of OLD_NORM_LITERALS) assert.doesNotMatch(normsBlock, literal, `no ${literal} left on a norms selector line`);
    }
});

test('D-tokens-1: grid headers, slab column, stock turn, groups and scrollbar leave gold and emerald', () => {
    assert.match(rules(shared, '.stock-matrix-page .norms-grid th'), /color:\s*var\(--color-text-muted\)/);
    const slab = rules(shared, '.stock-matrix-page .norms-grid thead th.ng-slab-col,\n.stock-matrix-page .ng-slab');
    assert.match(slab, /background:\s*var\(--color-surface-muted\)/);
    assert.match(slab, /border-right-color:\s*var\(--color-border\)/);
    const turn = rules(shared, '.stock-matrix-page .ng-stack-2col .ng-row-value.ng-turn-pcs,\n.stock-matrix-page .ng-stack-2col .ng-row-value.ng-turn-wt,\n.stock-matrix-page .ng-stack-2col .ng-row-value.ng-norm-weight');
    assert.match(turn, /color:\s*var\(--color-text-soft\)/);
    assert.match(turn, /border:\s*var\(--app-border-width\) solid var\(--color-border\)/);
    assert.match(rules(shared, '.stock-matrix-page .mfg-group-label'), /background:\s*var\(--color-surface-inset\)/);
    assert.match(rules(shared, '.stock-matrix-page .ng-totals-row td,\n.stock-matrix-page .ng-totals-row .ng-total,\n.stock-matrix-page .ng-totals-row .ng-grand'),
        /border-top:\s*var\(--app-border-width\) solid var\(--color-border-strong\)/);
    const wrap = rules(shared, '.stock-matrix-page .norms-grid-wrap');
    assert.match(wrap, /scrollbar-color:\s*var\(--color-text-muted\) transparent/);
    assert.doesNotMatch(wrap, /--gold/);
    assert.match(rules(shared, '.stock-matrix-page .norms-grid-wrap::-webkit-scrollbar-thumb'), /background:\s*var\(--color-text-muted\)/);
    const group = rules(shared, '.stock-matrix-page .norms-grid thead .ng-group');
    assert.match(group, /color:\s*var\(--color-text\)/);
    assert.match(group, /background:\s*var\(--color-surface-inset\)/);
    assert.doesNotMatch(group, /emerald|--color-primary/);
    const badge = lastRule(shared, '.norm-action-badge');
    assert.match(badge, /background:\s*var\(--color-text\)/);
    assert.match(badge, /color:\s*var\(--color-text-inverse\)/);
    assert.doesNotMatch(code(globals), /\.norm-action-badge\s*\{[^}]*--emerald/, 'the phone badge generation is ink too');
    /* Norm-weight confidence keeps its meaning: only the geometry fallback is a warning. */
    const fallback = rules(shared, '.stock-matrix-page .ng-stack-2col .ng-row-value.ng-norm-weight.is-fallback');
    assert.match(fallback, /color:\s*var\(--color-warning\)/);
    assert.match(fallback, /background:\s*var\(--color-warning-soft\)/);
    assert.match(rules(globals, '.ng-stack .ng-norm-weight.is-fallback'), /var\(--color-warning-soft\)/);
});

test('D-tokens-1: the selected product and the Product / MFG segment carry no gold', () => {
    for (const css of [rules(shared, '.stock-matrix-page .np-item.is-active'), rules(globals, '.stock-norms-page .np-item.is-active'), rules(stock, '.stx .np-item.is-active')]) {
        assert.match(css, /background:\s*var\(--color-row-selected\)/);
        assert.match(css, /border-color:\s*var\(--color-border-strong\)/);
        assert.match(css, /box-shadow:\s*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--color-text\)/);
        assert.doesNotMatch(css, /gold|accent/);
    }
    assert.match(rules(stock, '.stx .np-item.is-active::before'), /content:\s*none/, 'the old gold ::before bar is retired');
    const seg = rules(stock, '.stx .norm-type-tab.is-active');
    assert.match(seg, /background:\s*var\(--color-surface\)/);
    assert.match(seg, /color:\s*var\(--color-text\)/);
    assert.match(seg, /border:\s*var\(--app-border-width\) solid var\(--color-border\)/);
    assert.match(seg, /box-shadow:\s*var\(--elevation-1\)/);
    assert.match(rules(stock, '.stx .norm-type-tabs'), /background:\s*var\(--color-surface-inset\)/);
    assert.doesNotMatch(rules(globals, '.stock-norms-page .norm-type-tab.is-active'), /gold/);
});

test('D-tokens-1: StockNorms has no inline #a4302a; a missing avg weight is a danger class', () => {
    assert.doesNotMatch(stockNorms, /#a4302a/i);
    assert.equal((stockNorms.match(/className="ng-slab-avg is-missing"/g) || []).length, 2, 'both slab grids mark the missing average');
    assert.match(rules(stock, '.stx .ng-slab-avg.is-missing'), /color:\s*var\(--color-danger\)/);
    assert.match(rules(globals, '.ng-slab-avg.is-missing'), /color:\s*var\(--color-danger\)/);
});

test('D-tokens-2: norms grid text uses the compact table type tokens and the toolbar the 44px control height', () => {
    const header = /font-size:\s*var\(--fs-table-header-compact\)/;
    const cell = /font-size:\s*var\(--fs-table-cell-compact\)/;
    assert.match(rules(globals, '.ng-branch-code'), header);
    assert.match(rules(globals, '.ng-branch-name'), header);
    assert.match(rules(globals, '.ng-slab-avg'), header);
    assert.match(rules(globals, '.ng-slab-range'), cell);
    assert.match(rules(globals, '.np-stat'), cell);
    assert.match(rules(globals, '.np-stat em'), header);
    assert.match(rules(globals, '.ng-stack .ng-stack-norm,\n.ng-stack .ng-stack-norm-ro,\n.ng-stack .ng-stack-act,\n.ng-stack .ng-stack-diff'), cell);
    assert.match(rules(globals, '.ng-stack-sales .ng-sales-label'), header);
    assert.match(rules(stock, '.stx .norms-grid thead th'), header);
    assert.match(rules(stock, '.stx .norms-grid thead th'), /letter-spacing:\s*var\(--ls-table-header\)/);
    /* No px font pins left on the norms grid selectors named by the audit. */
    for (const selector of ['.ng-branch-code', '.ng-branch-name', '.ng-slab-range', '.ng-slab-avg', '.np-stat', '.np-stat em', '.ng-stack-sales .ng-sales-label']) {
        assert.doesNotMatch(rules(globals, selector), /font-size:\s*[\d.]+px/, `${selector} has no px font size`);
    }
    assert.doesNotMatch(rules(globals, '.ng-stack .ng-stack-diff'), /font-size:\s*11px/);
    /* Heights. */
    const md = /var\(--control-height-md\)/;
    assert.match(rules(globals, '.norms-main-actions .date-display-input-wrap'), /height:\s*var\(--control-height-md\) !important/);
    assert.match(rules(globals, '.norms-main-actions .btn,\n.norms-main-actions .btn-ghost,\n.norms-main-actions .btn-primary,\n.norms-main-actions .norm-icon-action'), /height:\s*var\(--control-height-md\) !important/);
    const normsDate = rules(globals, '.norms-date-picker .date-display-input-wrap');
    assert.match(normsDate, /min-height:\s*var\(--control-height-md\)/);
    /* The 30px right gutter was reserved for the retired ::after glyph. */
    assert.doesNotMatch(normsDate, /padding:[^;]*30px/, 'no dead right padding left over from the CSS glyph');
    const help = rules(globals, '.norms-help-btn');
    assert.match(help, /width:\s*var\(--control-height-md\)/);
    assert.match(help, /height:\s*var\(--control-height-md\)/);
    assert.match(rules(globals, '.stock-norms-page .norms-search input'), /height:\s*var\(--control-height-md\)/);
    assert.match(rules(stock, '.stx .norms-search input'), /min-height:\s*var\(--control-height-md\)/);
    assert.match(rules(stock, '.stx .norm-type-tab'), /min-height:\s*var\(--control-height-md\)/);
    assert.match(code(shared), /--norm-icon-size:\s*var\(--control-height-md\);/);
    assert.doesNotMatch(code(shared), /--norm-icon-size:\s*38px/);
    const npIcon = lastRule(shared, '.stock-matrix-page .np-icon');
    assert.match(npIcon, /width:\s*var\(--control-height-md\) !important/);
    assert.match(npIcon, /height:\s*var\(--control-height-md\) !important/);
    assert.match(lastRule(shared, '.stock-matrix-page .np-actions'), /repeat\(2, var\(--control-height-md\)\)/);
    /* The desktop toolbar block no longer pins 40px / 30px / 42px. */
    const toolbarLines = code(globals).split('\n').filter((line) => /norms-main-actions|norm-type-tab|norm-icon-action/.test(line)).join('\n');
    assert.doesNotMatch(toolbarLines, /repeat\(\d, 4[02]px\)/);
    assert.ok(md.test(rules(globals, '.stock-norms-page .norms-main-actions > .norm-type-tabs > .norm-type-tab')), 'segments are 44px targets');
});

test('D-tokens-8 / D-Main-Dashboard-mobile-39-25: data series use neutral ink, never the action gold or emerald', () => {
    const chart = cadence.slice(cadence.indexOf('<svg'), cadence.indexOf('</svg>'));
    assert.ok(chart.length > 100, 'the trend chart SVG is found');
    assert.doesNotMatch(chart, /var\(--accent\)/, 'no gold stroke, area or dot');
    assert.equal((chart.match(/var\(--color-text-soft\)/g) || []).length, 6, 'gradient stops, stroke, hover rule and both dot fills are soft ink');
    assert.match(chart, /stopColor="var\(--color-text-soft\)" stopOpacity="0\.32"/, 'area opacity kept');
    assert.match(chart, /data-missing-point/, 'gaps for months without records are kept');
    const stx = code(stock);
    assert.doesNotMatch(stx, /--accent:\s*var\(--color-accent\)/, 'the .page.stx blocks no longer re-point --accent to gold');
    assert.match(stx, /\.sov-sharebar__fill\s*\{[^}]*background:\s*var\(--color-text-soft\)/);
    assert.doesNotMatch(code(shared), /--sales-card-accent:\s*var\(--emerald\)/);
    /* DESIGN-R4-G4-FU3: the .sales-trend-chart / .sales-bar-chart /
       .sales-showroom-chart / .sales-trend-matrix family was orphaned when
       SalesTrendMatrix.jsx and SalesTrendDrillPanel.jsx were deleted, and is
       now gone from shared.css. The D-tokens-8 rule it used to carry (a plain
       Pearl surface, never an emerald wash or radial gradient behind data) is
       pinned on the data-card recipe that is still declared. */
    const dataCards = '.sales-page .sales-breakdown-card,\n.sales-page .sales-drill-card,\n.sales-page .sales-showroom-card,\n.sales-page .sales-rso-card';
    assert.match(rules(shared, dataCards), /background:\s*var\(--color-surface\);/);
    assert.doesNotMatch(rules(shared, dataCards), /emerald|radial-gradient/);
    assert.doesNotMatch(code(shared), /sales-trend-chart|sales-bar-chart|sales-showroom-chart|sales-trend-matrix/,
        'the orphaned trend-chart family is deleted, not restyled');
    assert.match(code(vendorsCss), /\.vnx-mixbar__seg--ordered\s*\{\s*background:\s*var\(--color-text-soft\);/);
    assert.match(code(vendorsCss), /\.vnx-mixlegend__dot--ordered\s*\{\s*background:\s*var\(--color-text-soft\);/);
    assert.match(code(vendorsCss), /\.vnx-mixbar__seg--approved\s*\{\s*background:\s*var\(--color-success\);/, 'approved keeps success');
    assert.match(code(vendorsCss), /\.vnx-mixbar__seg--rejected\s*\{\s*background:\s*var\(--color-danger\);/, 'rejected keeps danger');
});

test('D-tokens-8: payment method dots are one muted ink; CRM neutral tones are ink, categories keep their colours', () => {
    const hues = payments.slice(payments.indexOf('const METHOD_HUES = {'), payments.indexOf('};', payments.indexOf('const METHOD_HUES = {')));
    const entries = [...hues.matchAll(/^\s+(\w+):\s+(\w+),$/gm)];
    assert.equal(entries.length, 16, 'all sixteen known modes are listed');
    for (const [, mode, value] of entries) assert.equal(value, 'METHOD_DOT', `${mode} wears the neutral dot`);
    assert.match(payments, /const METHOD_DOT = 'var\(--color-text-muted\)';/);
    assert.match(payments, /const methodColor = \(mode\) => METHOD_HUES\[String\(mode \|\| ''\)\.toLowerCase\(\)\] \|\| METHOD_DOT;/, 'unknown modes get the same dot');
    assert.doesNotMatch(jsx(payments), /HUE_LIST|HUES\.(indigo|rose|amber|emerald)/);
    assert.match(crmShared, /indigo:\s+'var\(--color-text-soft\)'/);
    assert.match(crmShared, /violet:\s+'var\(--color-text-muted\)'/);
    assert.match(crmShared, /'gold-plain':\s+\{ label: 'Gold Plain', color: 'var\(--color-category-gold\)' \}/, 'category rows keep --color-category-*');
});

test('D-tokens-11: vendor drawers, the order peek warning, CRM rose and the realtime toast use tokens, not literals', () => {
    const LITERALS = /#f1f3fa|#eef0f7|#f7f8fc|rgba\(18,\s*28,\s*60|#1b2030|rgba\(245,\s*158,\s*11|rgba\(20,\s*19,\s*17|#a4302a|#7a8398|#9aa3b5|#8a93a8/i;
    assert.doesNotMatch(myProducts, LITERALS);
    assert.doesNotMatch(review, LITERALS);
    assert.doesNotMatch(peek, /rgba\(217,\s*119,\s*6|rgba\(245,\s*158,\s*11|#7c4a03|#8a6534/i);
    assert.doesNotMatch(peek, /\.opd-warn\s*\{/, 'the warning box left the inline <style>');
    assert.match(peek, /import '\.\.\/\.\.\/styles\/vendors-pages\.css';/, 'the drawer loads its own styles');
    for (const cls of ['vpd-skeleton', 'vpd-photo-main', 'vpd-thumb', 'vpd-photo-remove', 'vpd-photo-empty', 'vpd-warn', 'vpd-required', 'vpd-field-error', 'vpd-tip', 'vpd-error-list']) {
        assert.ok(myProducts.includes(cls), `VendorMyProducts uses .${cls}`);
    }
    for (const cls of ['vpd-skeleton', 'vpd-photo-main', 'vpd-thumb', 'vpd-photo-empty', 'vpd-muted', 'vpd-detail-grid__label', 'vpd-detail-grid__value']) {
        assert.ok(review.includes(cls), `VendorProductReview uses .${cls}`);
    }
    assert.match(myProducts, /className="sk-cell vpd-skeleton__photo"/, 'skeleton bars reuse the shared .sk-cell');
    const css = code(vendorsCss);
    const warn = rules(vendorsCss, '.vpd-warn,\n.opd-warn');
    assert.match(warn, /background:\s*var\(--color-warning-soft\)/);
    assert.match(warn, /border:\s*var\(--app-border-width\) solid color-mix\(in srgb, var\(--color-warning\) 30%, transparent\)/);
    assert.match(warn, /color:\s*var\(--color-text\)/);
    assert.match(rules(vendorsCss, '.opd-warn strong'), /color:\s*var\(--color-warning\)/);
    assert.match(rules(vendorsCss, '.opd-warn > span'), /color:\s*var\(--color-text-soft\)/);
    assert.match(rules(vendorsCss, '.vpd-photo-remove'), /background:\s*color-mix\(in srgb, var\(--color-neutral-950\) 85%, transparent\)/);
    assert.match(rules(vendorsCss, '.vpd-photo-remove'), /color:\s*var\(--color-text-inverse\)/);
    assert.match(rules(vendorsCss, '.vpd-photo-main'), /background:\s*var\(--color-surface-inset\)/);
    assert.match(rules(vendorsCss, '.vpd-thumb'), /border:\s*var\(--app-border-width\) solid var\(--color-border\)/);
    /* The cover photo is a state, so it uses the app's neutral selection pair
       (platinum strong line + ice ring) and a worded badge — never gold. */
    const cover = rules(vendorsCss, '.vpd-thumb.is-primary');
    assert.match(cover, /border-color:\s*var\(--color-border-strong\)/);
    assert.match(cover, /box-shadow:\s*0 0 0 2px var\(--color-row-selected\)/);
    assert.doesNotMatch(cover, /gold|--color-accent/, 'action gold never marks which photo is the cover');
    assert.match(rules(vendorsCss, '.vpd-thumb-cover'), /color:\s*var\(--color-text-inverse\)/);
    assert.match(myProducts, /\{i === 0 && <span className="vpd-thumb-cover">Cover<\/span>\}/, 'the cover photo says so in words');
    assert.match(rules(vendorsCss, '.vpd-detail-grid__label'), /color:\s*var\(--color-text-muted\)/);
    assert.match(rules(vendorsCss, '.vpd-detail-grid__value'), /color:\s*var\(--color-text\)/);
    assert.doesNotMatch(css.slice(css.indexOf('.vpd-skeleton')), /#[0-9a-f]{3,8}\b|rgba\(/i, 'the new drawer classes hold no literals');
    assert.doesNotMatch(crmDashboard, /#be123c/i);
    assert.equal((crmDashboard.match(/TONES\.rose/g) || []).length, 5, 'the three return / non-conversion tones joined the two existing TONES.rose uses');
    const toast = notifier.slice(notifier.indexOf('const onRejected'), notifier.indexOf('const onDeletedByStaff'));
    assert.match(toast, /<AppButton\s+variant="primary"\s+size="sm"/);
    assert.doesNotMatch(toast, /<button|#b88a4a|#fff|fontSize|padding:/i, 'no inline button styling');
    assert.doesNotMatch(code(globals), /\.sk-cell\s*\{[^}]*rgba\(200,\s*161,\s*90/, 'the shared skeleton shimmer is platinum');
});

test('D-tokens-13: one info-blue link rule, underline on hover, ice selection', () => {
    const source = code(globals);
    assert.match(source, /:where\(a\)\s*\{\s*color:\s*var\(--color-info\);\s*text-decoration:\s*none;/);
    assert.match(source, /:where\(a:hover\)\s*\{\s*color:\s*var\(--color-info\);\s*\}/);
    assert.match(source, /:where\(a:not\(\[class\]\):hover\)\s*\{\s*text-decoration:\s*underline;\s*\}/, 'plain content links underline on hover; classed nav links do not');
    assert.doesNotMatch(source, /(^|[}\n])\s*a\s*\{[^}]*--gold/, 'the gold link generations are gone');
    assert.doesNotMatch(source, /(^|[}\n])\s*a:hover\s*\{[^}]*--gold/);
    const selections = [...source.matchAll(/(^|[}\n])\s*::selection\s*\{([^}]*)\}/g)].map((m) => m[2]);
    assert.equal(selections.length, 1, 'one ::selection rule');
    assert.match(selections[0], /background:\s*var\(--color-provenance-soft\)/);
    assert.match(selections[0], /color:\s*var\(--color-text\)/);
});

test('D-Order-exceptions-VendorO-10: record links in AppDataTable read info blue, buttons keep gold', () => {
    assert.match(rules(shared, '.app-data-table__table td a:not(.app-button)'), /color:\s*var\(--color-info\)/);
    const hover = rules(shared, '.app-data-table__table td a:not(.app-button):hover');
    assert.match(hover, /color:\s*var\(--color-info\)/);
    assert.match(hover, /text-decoration:\s*underline/);
});

test('D-Main-Dashboard-mobile-39-22: phones keep the ice crumb above the title', () => {
    const source = code(globals);
    const match = source.match(/@media \(max-width: 480px\) \{\s*\.topbar-page \.topbar-page-label \{([^}]*)\}\s*\}/);
    assert.ok(match, 'the phone topbar block exists');
    const block = match[1];
    assert.doesNotMatch(block, /display:\s*none/);
    assert.match(block, /display:\s*inline-flex/);
    assert.match(block, /font-size:\s*var\(--fs-3xs\)/);
    assert.match(block, /color:\s*var\(--color-provenance\)/);
    assert.match(block, /background:\s*var\(--color-provenance-soft\)/);
});

test('D-Calling-workspace-deskto-10: the date control is the 44px Pearl field with the icon inside and a real placeholder', () => {
    const base = rules(globals, '.date-display-input-wrap,\n.sales-date-input-wrap');
    assert.match(base, /box-sizing:\s*border-box/, '44px includes the border (was 46px)');
    assert.match(base, /border:\s*var\(--app-border-width\) solid var\(--color-border\)/);
    assert.match(base, /border-radius:\s*var\(--r-control\)/);
    assert.match(base, /background:\s*var\(--color-surface-muted\)/);
    /* The .ctl layout has to be a CHILD selector: responsive-system.css loads
       after globals.css and sets `justify-content: space-between` on the bare
       class, which at equal specificity would pin the icon left and throw the
       value right. */
    const ctl = rules(globals, '.date-display-field > .date-display-input-wrap');
    assert.match(ctl, /height:\s*var\(--control-height-md\)/);
    assert.match(ctl, /justify-content:\s*flex-start/, 'the value follows the icon, it is not pushed to the far edge');
    assert.match(ctl, /gap:\s*var\(--space-2\)/);
    const responsive = read('src/styles/responsive-system.css');
    assert.match(rules(responsive, '.date-display-input-wrap'), /justify-content:\s*space-between/,
        'the later sheet still carries space-between, so the child selector above is load-bearing');
    assert.doesNotMatch(code(globals), /(^|[}\n])\s*\.date-display-input-wrap\s*\{[^}]*justify-content:\s*flex-start/,
        'the .ctl layout is not declared on the bare class, where the later sheet would beat it');
    assert.match(rules(globals, '.date-display-input-wrap .date-display-value.is-placeholder'), /color:\s*var\(--color-text-muted\)/);
    const label = rules(globals, '.date-display-field > .date-display-field__label');
    assert.match(label, /text-transform:\s*none !important/);
    assert.match(label, /letter-spacing:\s*0 !important/);
    /* The label rides the shared label scale, so it matches its sibling
       filter labels at every step instead of being pinned to 12px. */
    assert.match(label, /font-size:\s*var\(--fs-label\) !important/);
    assert.doesNotMatch(label, /--app-font-xs/, 'no 12px pin on the date label');
    assert.doesNotMatch(code(globals), /(^|[}\n])\s*\.date-display-input-wrap::after/, 'no CSS-drawn glyph on the shared control');
    const markup = jsx(dateField);
    assert.match(markup, /<span className="app-field__label date-display-field__label"/);
    assert.doesNotMatch(markup, /&nbsp;/, 'no leading icon + nbsp in the label');
    const wrap = markup.slice(markup.indexOf('className="date-display-input-wrap"'));
    assert.match(wrap, /<IconCalendar size=\{14\} className="date-display-input-wrap__icon" \/>/, 'the icon is inside the field');
    assert.match(dateField, /export const DATE_PLACEHOLDER_FILTER = 'Any day';/);
    assert.match(dateField, /export const DATE_PLACEHOLDER_FORM = 'Choose a date';/);
    assert.match(markup, /const shown = hasValue \? prettyDate\(value\) : emptyText;/, 'an empty value never renders prettyDate\'s "-"');
});

/* ── CLEANUP-R2-G3-FU5: one shell offset, not eight ─────────────────────── */

test('the shell content offset is declared once, from the topbar-height token', () => {
    /* globals.css carried seven earlier .shell-content padding-top rules
       (72/68/58/56/54!important/60/56px). Every one of them was already dead:
       the later unconditional token rule has the same specificity, comes last
       and is !important, so it won outright, and responsive-system.css repeats
       the same token rule for the mobile block. They are deleted, so a reader
       can no longer mistake any of those pixel values for the live offset. */
    const declarations = [...code(globals).matchAll(/(?:^|[}\n])\s*\.shell-content\s*\{([^}]*)\}/g)]
        .map(([, body]) => body)
        .filter((body) => /padding-top\s*:/.test(body));
    assert.equal(declarations.length, 1, 'exactly one .shell-content padding-top survives in globals.css');
    assert.match(declarations[0], /padding-top:\s*var\(--shell-topbar-h\) !important/,
        'and it is the --shell-topbar-h token lock');
    /* The non-padding rule that shares the class stays. */
    assert.match(rules(globals, '.shell-content'), /flex:\s*1/);
    /* responsive-system.css keeps its own copy of the same token rule. */
    const responsive = read('src/styles/responsive-system.css');
    assert.match(code(responsive), /\.shell-content\s*\{[^}]*padding-top:\s*var\(--shell-topbar-h\) !important/,
        'the mobile block still locks the same token');
    assert.doesNotMatch(code(responsive), /\.shell-content\s*\{[^}]*padding-top:\s*\d+px/,
        'and no pixel offset hides there either');
});

/* ── DESIGN-R2-G2-FU7: no hue means data in the norms matrix ────────────── */

test('the norms matrix Stock and Sales columns and the sold values carry no hue', () => {
    /* D-tokens-1: a colour must mean a state or an action, never "this column
       holds stock" or "this number is a sale". Both columns read the platinum
       surface with the shared border, and sold pieces/weight read the soft ink
       on platinum that .ng-stack-actwt already uses. */
    for (const selector of ['.stock-matrix-page .ng-stack-2col .ng-col-stock',
        '.stock-matrix-page .ng-stack-2col .ng-col-sales']) {
        const declarations = rules(shared, selector);
        assert.match(declarations, /background:\s*var\(--color-surface-muted\)/, `${selector} is platinum`);
        assert.match(declarations, /border-color:\s*var\(--glass-border\)/, `${selector} takes the shared border`);
        assert.doesNotMatch(declarations, /--color-emerald-500|--color-blue-500|--color-success|--norm-blue|--norm-green/,
            `${selector} names no hue`);
    }
    const sold = rules(shared, '.stock-matrix-page .ng-stack-2col .ng-row-value.ng-sale-pcs,\n.stock-matrix-page .ng-stack-2col .ng-row-value.ng-sale-wt');
    assert.match(sold, /color:\s*var\(--color-text-soft\)/);
    assert.match(sold, /background:\s*var\(--color-surface-muted\)/);
    assert.doesNotMatch(sold, /--color-emerald-500|--color-blue-500|--color-success/, 'a sale is not a success state');
    /* The four now-unused custom properties are gone; the two that still mean
       a state stay. */
    for (const dead of ['--norm-blue-soft', '--norm-blue-border', '--norm-green-soft', '--norm-green-border']) {
        assert.equal(shared.includes(dead), false, `${dead} is deleted, nothing references it`);
    }
    for (const live of ['--norm-red-soft', '--norm-gold-soft']) {
        assert.ok(shared.includes(live), `${live} stays — it marks a state, not a kind of data`);
    }
    /* The zero-sales danger tint is a state and is untouched. */
    assert.match(rules(shared, '.stock-matrix-page .ng-stack-2col .ng-col-sales.is-zero'), /var\(--norm-red-soft\)/);
});
