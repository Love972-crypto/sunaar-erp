/* DESIGN-R3-G1: retargeted for Anvatrix. Pearl dashboard.css / kpi.css /
 * sales-reporting-filters.css are gone; rules live on Anvatrix bridges and
 * the Home Dashboard uses Surface + PageHeader + Stat.
 *   node --test web/test/design-r3-g1.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const rules = (css, selector) => {
    const found = [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};
const media = (css, query) => {
    const source = code(css);
    const at = source.indexOf(`@media ${query}`);
    assert.ok(at >= 0, `@media ${query} exists`);
    let depth = 0;
    for (let index = source.indexOf('{', at); index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        else if (source[index] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(source.indexOf('{', at) + 1, index);
        }
    }
    throw new Error(`unterminated @media ${query}`);
};

const shared = read('src/components/shared/shared.css');
const kpiCss = read('src/anvatrix/kpi-bridge.css');
const kpiCard = read('src/components/shared/KpiCard.jsx');
const dashboardCss = read('src/anvatrix/dashboard-parts-bridge.css');
const dashboard = jsx(read('src/pages/Dashboard.jsx'));
const filters = jsx(read('src/components/sales/SalesReportingFilters.jsx'));
const filtersCss = read('src/anvatrix/sales-reporting-bridge.css');
const tokens = read('src/anvatrix/design/tokens.css');

test('desktop-1-7 / mobile-39-14: toolbars stay off warm cream on Anvatrix bridges', () => {
    for (const [name, css] of [['shared.css', shared], ['dashboard-parts-bridge.css', dashboardCss], ['sales-reporting-bridge.css', filtersCss]]) {
        assert.doesNotMatch(css, /rgba\(\s*255,\s*250,\s*240/, `${name} has no hard-coded warm cream`);
    }
    assert.match(rules(shared, '.entity-toolbar'), /display:\s*flex|min-height:/);
});

test('desktop-1-7: performance toolbar stays static over the rows', () => {
    const staticRule = rules(dashboardCss, '.showroom-target-toolbar--performance.entity-toolbar,\n.showroom-target-table--performance .showroom-target-toolbar.entity-toolbar');
    assert.match(staticRule, /position:\s*static/);
    assert.match(staticRule, /box-shadow:\s*none/);
});

test('mobile-39-14: phones get a static one-row toolbar', () => {
    const phone = media(dashboardCss, '(max-width: 767px)');
    const toolbar = rules(phone, '.showroom-target-table .showroom-target-toolbar.entity-toolbar');
    assert.match(toolbar, /position:\s*static/);
    assert.match(toolbar, /flex-wrap:\s*nowrap/, 'search and sort share one row');
});

test('desktop-1-10: the as-of chip is ice-blue provenance', () => {
    assert.match(filters, /todayFeedAt/, 'the filters take a Today feed instant');
    assert.match(filters, /tone:\s*'provenance'/);
    assert.doesNotMatch(filters, /tone:\s*'neutral',\s*label:\s*`Updated/, 'the as-of chip is never neutral grey');
});

test('desktop-1-10: SalesReportingFilters still supports appliedPreset when a page opts in', () => {
    assert.match(filters, /appliedPreset = false/, 'pages opt into the preset name and the count');
    assert.match(filters, /Applied: \{appliedPreset &&/);
});

test('Home Dashboard is Anvatrix Surface + PageHeader with period captions', () => {
    assert.match(dashboard, /<PageHeader/);
    assert.doesNotMatch(dashboard, /usePageHeaderSet/);
    assert.match(dashboard, /periodCaption/);
    assert.match(dashboard, /subTone="provenance"/);
    assert.match(dashboard, /Kitty is not inside Total sales|never inside Total sales/);
    assert.match(dashboard, /MISSING\.|No data|No observed sales/);
    assert.match(dashboard, /PAGINATION_PAGE_SIZE/);
});

test('filter card surface lives on sales-reporting-bridge', () => {
    const card = rules(filtersCss, '.sales-reporting-filters--card');
    assert.match(card, /background:\s*var\(--/);
    assert.match(card, /border-radius:\s*var\(--r-card\)/);
});

test('KpiCard missing still mutes a non-figure headline', () => {
    assert.match(kpiCard, /missing/);
    assert.match(code(kpiCss), /\.kpi/);
});

test('Anvatrix tokens keep Roboto Condensed only', () => {
    assert.match(tokens, /font-family: "Roboto Condensed"/);
    assert.doesNotMatch(code(tokens), /Oswald|Italiana|Cormorant|Manrope/i);
});
