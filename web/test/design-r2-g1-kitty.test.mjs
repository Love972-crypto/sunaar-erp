/* DESIGN-R2-G1-FU11 — the Sales Dashboard gets the Main Dashboard's ONE compact
 * phone Kitty card (D-Main-Dashboard-mobile-39-6), instead of four stacked
 * cards about 860px tall.
 * Reads source files only — no browser, no server, nothing written to disk:
 *   node --test web/test/design-r2-g1-kitty.test.mjs
 *
 * What is pinned here:
 *  - KittyOverview takes `compact` and, when it is true, renders ONE
 *    MobileDataCard `.dbx-kitty-card` with the gross-new headline, the
 *    achievement line and exactly four fields, with the JewelDB source fields
 *    behind the shared DisclosureButton.
 *  - The Sales Dashboard passes it from the SHARED viewport hook, never a
 *    fourth private copy of the breakpoint.
 *  - The desktop (non-compact) shape is untouched: four cards in `.dbx-kitty`.
 *  - HeadTarget is defined once, in DashboardParts, and imported by the Main
 *    Dashboard — the two pages show one target line, not two copies.
 *  - The compact card reuses the existing `.dbx-kitty-card*` rules; no parallel
 *    set was added, and no figure is invented (unknown reads 'No data').
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** Source with comments stripped, so a comment can never satisfy an assertion. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const parts = code(read('src/components/sales/DashboardParts.jsx'));
const dashboard = code(read('src/pages/Dashboard.jsx'));
const salesDashboard = code(read('src/pages/sales/SalesDashboard.jsx'));
const dashboardCss = read('src/styles/dashboard.css');

/** The body of KittyOverview, from its signature to the closing `\n};`. */
const kittyOverview = () => {
    const match = /export const KittyOverview = [\s\S]*?\n\};/.exec(parts);
    assert.ok(match, 'KittyOverview exists in DashboardParts.jsx');
    return match[0];
};
/** Its `if (compact) { … }` branch only. */
const compactBranch = () => {
    const body = kittyOverview();
    const start = body.indexOf('    if (compact) {');
    assert.notEqual(start, -1, 'KittyOverview has a compact branch');
    const end = body.indexOf('\n    return (', start);
    assert.notEqual(end, -1, 'the compact branch returns before the desktop return');
    return body.slice(start, end);
};

test('KittyOverview accepts `compact` and the Sales Dashboard passes it from the shared hook', () => {
    assert.match(kittyOverview(), /^export const KittyOverview = \(\{ targets, kittyHead, month, compact = false \}\) => \{/,
        'compact is an explicit prop, defaulting to the desktop shape');

    assert.match(salesDashboard, /<KittyOverview targets=\{targets\} kittyHead=\{kittyHead\} month=\{targetMonth\} compact=\{compact\} \/>/,
        'the Sales Dashboard passes compact');
    assert.match(salesDashboard, /const compact = useCompactView\(\);/, 'from the shared viewport hook');
    assert.match(salesDashboard, /useCompactView,?\n\} from '\.\.\/\.\.\/components\/shared\/index\.js';/,
        'imported from the shared barrel, not redefined here');
    /* Part 1 of the item: the breakpoint is never copied again. */
    assert.doesNotMatch(salesDashboard, /matchMedia\(/, 'SalesDashboard keeps no private media query of its own');
});

test('the compact branch is ONE .dbx-kitty-card with the gross-new headline and four fields', () => {
    const branch = compactBranch();

    assert.match(branch, /<MobileDataCard className="dbx-kitty-card"/, 'one card, the shared Kitty card class');
    assert.equal((branch.match(/<MobileDataCard\b/g) || []).length, 2,
        'exactly two cards: the Kitty card and the disclosed source-fields card — never four stacked cards');
    assert.doesNotMatch(branch, /<ResponsiveGrid/, 'the phone shape is not a grid of cards');

    /* The headline: label and amount in the shared head/label/value trio. */
    assert.match(branch, /className="dbx-kitty-card__head"/);
    assert.match(branch, /<span className="dbx-kitty-card__label">Gross new Kitty value<\/span>/,
        'the headline is the gross new Kitty value (OQ-13)');
    assert.match(branch, /dbx-kitty-card__value\$\{isKnown\(summary\?\.grossNewValue\) \? '' : ' is-missing'\}/,
        'an unknown gross-new value is drawn as missing, never as a figure');
    assert.match(branch, /\{moneyText\(summary\?\.grossNewValue\)\}/, 'and reads through moneyText, so unknown says "No data"');

    /* The achievement line is the SAME component the Main Dashboard uses. */
    assert.match(branch, /<HeadTarget state="ready" summary=\{kittyHead\} configured=\{configured\} suffix=" base-tier target" \/>/,
        'the achievement line is the shared HeadTarget');
    assert.match(branch, /\{sourceState && <span>\{sourceState\}<\/span>\}/, 'and any Kitty source state sits beside it');

    /* Exactly the four fields the item names, in order. */
    const keys = [...branch.matchAll(/\{ key: '([a-z-]+)',/g)].map((m) => m[1]);
    assert.deepEqual(keys, ['accounts', 'collections', 'linked', 'showrooms'],
        'four fields: new accounts, collection_value, the linked-invoice row and the showroom count');
    assert.match(branch, /label: 'New accounts opened', value: countText\(summary\?\.newAccounts\)/);
    assert.match(branch, /label: 'Collection · collection_value', value: collectionValue/,
        'the unconfirmed field keeps its JewelDB source name');
    assert.match(branch, /label: linkedLabel, value: linkedAvailable \? amount\(linked\.value\) : 'Source not configured'/,
        'D-Main-Dashboard-mobile-39-7: the meaning is in the label and only when the source is available');
    assert.match(branch, /label: 'Showrooms with Kitty records', value: showroomsText/);

    /* Nothing missing is shown as a zero. */
    assert.doesNotMatch(branch, /\|\|\s*0\b|\?\?\s*0\b/, 'no unknown figure falls back to 0');
});

test('the JewelDB source fields sit behind the shared DisclosureButton, closed', () => {
    const branch = compactBranch();
    assert.match(branch, /<DisclosureButton className="dbx-disclosure" expanded=\{open\} controls="dbx-kitty-source"/,
        'the shared disclosure head, wired to the region it opens');
    assert.match(branch, /\{open \? 'Hide Kitty source fields' : 'More Kitty fields'\}/,
        'the phone label is "More Kitty fields", as the Main Dashboard says it');
    assert.match(branch, /<div id="dbx-kitty-source" hidden=\{!open\}>/, 'the region is hidden until it is opened');
    assert.match(kittyOverview(), /const \[open, setOpen\] = useState\(false\);/, 'and starts closed');

    /* The four unconfirmed source fields, plus the unattributed row only when there is one. */
    const source = /const sourceFields = \[[\s\S]*?\n    \];/.exec(kittyOverview());
    assert.ok(source, 'sourceFields exists');
    for (const field of ['pre_value_total', 'pre_acc_total', 'net_value_total', 'net_acc_total']) {
        assert.match(source[0], new RegExp(field.replace(/_/g, '_')), `${field} keeps its source field name`);
    }
    assert.match(source[0], /Number\(summary\.unattributedRows\) > 0/,
        '"Rows without a showroom" appears only when the payload reports some');
    assert.doesNotMatch(source[0], /'Showrooms with Kitty records'/,
        'the showroom count is on the card above, not repeated inside the disclosure');

    /* window.confirm is forbidden app-wide; the disclosure is a real button. */
    assert.doesNotMatch(compactBranch(), /window\.confirm|onClick=\{\(\) => \{\}\}/);
});

test('the desktop Kitty shape is unchanged: four cards in .dbx-kitty', () => {
    const body = kittyOverview();
    const desktop = body.slice(body.lastIndexOf('\n    return ('));
    assert.match(desktop, /<ResponsiveGrid mobile=\{1\} tablet=\{2\} desktop=\{4\} className="dbx-kitty">/);
    assert.equal((desktop.match(/<MobileDataCard\b/g) || []).length, 4, 'the four desktop cards are still there');
    for (const title of ['Gross new Kitty value', 'Accounts', 'Kitty amounts', 'Linked invoice sales']) {
        assert.ok(desktop.includes(title), `${title} still renders on the desktop shape`);
    }
    /* The intro note and the provenance chip render at BOTH widths. */
    assert.equal((kittyOverview().match(/dbx-report-note/g) || []).length, 2,
        'the "not included in Total Sales" note is on the phone card too');
    assert.equal((kittyOverview().match(/data-kitty-synced=/g) || []).length, 2,
        'and so is the Kitty provenance chip');
});

test('HeadTarget is defined once, in DashboardParts, and imported by the Main Dashboard', () => {
    assert.match(parts, /export const HeadTarget = \(\{ state, summary, configured, suffix = '' \}\) => \{/,
        'HeadTarget lives in the shared reporting parts');
    assert.doesNotMatch(dashboard, /const HeadTarget = /, 'the Main Dashboard keeps no private copy');
    assert.match(dashboard, /HeadTarget,[\s\S]{0,200}\} from '\.\.\/components\/sales\/DashboardParts\.jsx';/,
        'it imports the shared one');
    /* One definition across all of web/src. */
    const defs = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(new URL(dir, new URL('../src/', import.meta.url)), { withFileTypes: true })) {
            if (entry.isDirectory()) walk(`${dir}${entry.name}/`);
            else if (entry.name.endsWith('.jsx') && /(?:const|function) HeadTarget\b/.test(read(`src/${dir}${entry.name}`))) {
                defs.push(`src/${dir}${entry.name}`);
            }
        }
    };
    walk('');
    assert.deepEqual(defs, ['src/components/sales/DashboardParts.jsx'], 'exactly one definition of HeadTarget');
});

test('the compact card reuses the existing .dbx-kitty-card rules — no parallel set', () => {
    for (const selector of ['.dbx-kitty-card.mobile-data-card', '.dbx-kitty-card__head', '.dbx-kitty-card__label',
        '.dbx-kitty-card__value', '.dbx-kitty-mtd', '.dbx-disclosure']) {
        assert.ok(dashboardCss.includes(selector), `${selector} is already declared in dashboard.css`);
    }
    /* Those classes exist only in dashboard.css, so one rule serves both pages. */
    const others = ['src/components/shared/shared.css', 'src/components/sales/sales-reporting-filters.css']
        .filter((file) => read(file).includes('.dbx-kitty-card'));
    assert.deepEqual(others, [], 'no second .dbx-kitty-card rule set was added elsewhere');
});
