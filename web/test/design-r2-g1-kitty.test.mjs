/* DESIGN-R2-G1-FU11 — the Sales Dashboard gets the Main Dashboard's ONE compact
 * phone Kitty card (D-Main-Dashboard-mobile-39-6), instead of four stacked
 * cards about 860px tall.
 * Reads source files only — no browser, no server, nothing written to disk:
 *   node --test web/test/design-r2-g1-kitty.test.mjs
 *
 * What is pinned here (RETARGETED 21-Sep-2026): the owner's OB-26 replaced the
 * Sales Dashboard's own KittyOverview with the SHARED KittyMtd both dashboards
 * mount, and step (3) of that decision deleted KittyOverview. Every assertion
 * below therefore reads KittyMtd. Two had to change shape with it, and both say
 * so in their own message: KittyMtd hoists the disclosure into a `const`
 * outside the compact branch (so that branch holds ONE MobileDataCard, not
 * two), and its desktop shape is four KpiCards rather than four MobileDataCards.
 * Nothing was dropped.
 *  - KittyMtd takes `compact` and, when it is true, renders ONE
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
const dashboardCss = read('src/anvatrix/dashboard-parts-bridge.css');

/** The body of the SHARED KittyMtd, from its signature to the closing `\n};`. */
const kittyMtd = () => {
    const match = /export const KittyMtd = [\s\S]*?\n\};/.exec(parts);
    assert.ok(match, 'KittyMtd exists in DashboardParts.jsx');
    return match[0];
};
/** Its `if (compact) { … }` branch only. */
const compactBranch = () => {
    const body = kittyMtd();
    const start = body.indexOf('    if (compact) {');
    assert.notEqual(start, -1, 'KittyMtd has a compact branch');
    const end = body.indexOf('\n    return (', start);
    assert.notEqual(end, -1, 'the compact branch returns before the desktop return');
    return body.slice(start, end);
};

test('the phone Kitty card accepts `compact` and missing values stay words', () => {
    assert.match(kittyMtd(), /^export const KittyMtd = \(\{ targets, kittyHead, compact = false \}\) => \{/,
        'compact is an explicit prop, defaulting to the desktop shape');
    assert.doesNotMatch(parts, /KittyOverview/, 'the retired second Kitty card is deleted, not merely unmounted');
    assert.match(compactBranch(), /<Stat\b[\s\S]*?label="Gross new Kitty value"/, 'compact uses Anvatrix Stat');
    assert.match(compactBranch(), /missing=\{!isKnown\(summary\?\.grossNewValue\) \? 'No data' : null\}/);
    assert.match(dashboard, /id="dbx-kitty"/, 'Home still has a Kitty section');
    /* PREMISE UPDATED 24-Sep-2026 (owner: FTD beside MTD in the Kitty block):
       Home's Kitty cards come from kittyWindowModel, whose month half keeps a
       missing gross new value as the words "No data" (kitty-window-model.test.mjs). */
    assert.match(dashboard, /kittyMonthStats\(\{\s*summary: kittySummaryRow,/);
    assert.match(read('src/pages/sales/kittyWindowModel.js'), /known\(value\) \? \{ value: money \? formatMoney\(value, \{ compact: true \}\) : fullN\(value\) \} : \{ missing: MISSING\.noData \}/);
    assert.match(salesDashboard, /label="Gross new Kitty value"|Kitty · gross new|grossNewValue|kittyBlockStats\(/, 'Sales Dashboard still surfaces Kitty');
    assert.doesNotMatch(salesDashboard, /matchMedia\(/, 'SalesDashboard keeps no private media query of its own');
});

test('the compact branch is ONE Stat headline with four detail facts', () => {
    const branch = compactBranch();

    assert.match(branch, /label="Gross new Kitty value"/, 'the headline is the gross new Kitty value (OQ-13)');
    assert.equal((branch.match(/<Stat\b/g) || []).length, 1, 'one Stat in the compact branch');
    assert.match(branch, /\{disclosure\}/, 'and the shared disclosure is rendered after it');
    assert.doesNotMatch(branch, /<ResponsiveGrid/, 'the phone shape is not a grid of cards');
    assert.match(branch, /missing=\{!isKnown\(summary\?\.grossNewValue\) \? 'No data' : null\}/);
    assert.match(branch, /<HeadTarget state="ready" summary=\{kittyHead\} configured=\{configured\} suffix=" base-tier target" \/>/,
        'the achievement line is the shared HeadTarget');
    assert.match(branch, /\{sourceState && <span>\{sourceState\}<\/span>\}/, 'and any Kitty source state sits beside it');

    for (const label of ['New accounts opened', 'Collection · collection_value', 'Showrooms with Kitty records']) {
        assert.match(branch, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), label);
    }
    assert.match(kittyMtd(), /const linkedLabel = linkedAvailable \? 'Redeemed into bills' : 'Linked invoice sales'/);
    assert.match(branch, /linkedLabel/);
    assert.match(branch, /already counted in invoice sales|linkedNote/);
    assert.doesNotMatch(branch, /\|\|\s*0\b|\?\?\s*0\b/, 'no unknown figure falls back to 0');
});

test('the JewelDB source fields sit behind the shared DisclosureButton, closed', () => {
    const branch = compactBranch();
    /* RETARGETED: the disclosure is built once for both widths, so it is read
       from the component body rather than from inside the compact branch. */
    const body = kittyMtd();
    assert.match(body, /<DisclosureButton className="dbx-disclosure" expanded=\{open\} controls="dbx-kitty-source"/,
        'the shared disclosure head, wired to the region it opens');
    assert.match(body, /\{open \? 'Hide Kitty source fields' : compact \? 'More Kitty fields' : 'Show Kitty source fields'\}/,
        'the phone label is "More Kitty fields", as the Main Dashboard says it');
    assert.match(body, /<div id="dbx-kitty-source" hidden=\{!open\}>/, 'the region is hidden until it is opened');
    assert.match(body, /const \[open, setOpen\] = useState\(false\);/, 'and starts closed');
    assert.match(branch, /\{disclosure\}/, 'and the compact branch renders it');

    /* The four unconfirmed source fields, plus the unattributed row only when there is one. */
    const source = /const sourceFields = \[[\s\S]*?\n    \];/.exec(kittyMtd());
    assert.ok(source, 'sourceFields exists');
    for (const field of ['pre_value_total', 'pre_acc_total', 'net_value_total', 'net_acc_total']) {
        assert.match(source[0], new RegExp(field.replace(/_/g, '_')), `${field} keeps its source field name`);
    }
    assert.match(source[0], /Number\(summary\.unattributedRows\) > 0/,
        '"Rows without a showroom" appears only when the payload reports some');
    /* RETARGETED: one sourceFields list now serves both widths, so the showroom
       row is dropped from it ONLY on a phone, where the card above already
       carries it. The rule is unchanged; it is now written as a guard. */
    assert.match(source[0], /\.\.\.\(compact \? \[\] : \[\{ key: 'showrooms', label: 'Showrooms with Kitty records'/,
        'on a phone the showroom count is on the card above, not repeated inside the disclosure');

    /* window.confirm is forbidden app-wide; the disclosure is a real button. */
    assert.doesNotMatch(compactBranch(), /window\.confirm|onClick=\{\(\) => \{\}\}/);
});

test('the desktop Kitty shape is four Stats in .dbx-kitty, and the chip renders at both widths', () => {
    const body = kittyMtd();
    const desktop = body.slice(body.lastIndexOf('\n    return ('));
    assert.match(desktop, /<ResponsiveGrid mobile=\{1\} tablet=\{2\} desktop=\{4\} className="dbx-kitty">/);
    assert.equal((desktop.match(/<Stat\b/g) || []).length, 4, 'the four desktop Stats are still there');
    for (const label of ['Gross new Kitty value', 'New accounts opened', 'Collection · collection_value']) {
        assert.ok(desktop.includes(label), `${label} still renders on the desktop shape`);
    }
    assert.match(desktop, /label=\{linkedLabel\}/);
    assert.equal((body.match(/data-kitty-synced=/g) || []).length, 1, 'the Kitty provenance chip is written once');
    assert.equal((body.match(/\{chips\}/g) || []).length, 2, 'and rendered at both widths');
    assert.match(dashboard, /Not added to Total Sales/);
});

test('HeadTarget is defined once, in DashboardParts, and imported by the Main Dashboard', () => {
    assert.match(parts, /export const HeadTarget = \(\{ state, summary, configured, suffix = '' \}\) => \{/,
        'HeadTarget lives in the shared reporting parts');
    assert.doesNotMatch(dashboard, /const HeadTarget = /, 'the Main Dashboard keeps no private copy');
    assert.doesNotMatch(salesDashboard, /const HeadTarget = /, 'and neither does the Sales Dashboard');
    /* OB-26 (owner batch 13): neither page renders HeadTarget directly any more.
       The shared SalesHeadGrid and KittyMtd render it, in the same module that
       defines it, so both dashboards read ONE target line. What is pinned is
       that the shared parts render it and no page holds a copy. */
    assert.match(parts, /<HeadTarget state=/, 'the shared parts render it');
    for (const page of [dashboard, salesDashboard]) {
        assert.doesNotMatch(page, /<HeadTarget\b/, 'no page renders a target line of its own');
    }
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
        assert.ok(dashboardCss.includes(selector), `${selector} is already declared in dashboard-parts-bridge.css`);
    }
    /* Those classes live in the dashboard bridge, so one rule serves both pages. */
    const others = ['src/components/shared/shared.css', 'src/anvatrix/sales-reporting-bridge.css']
        .filter((file) => fs.existsSync(new URL(`../${file}`, import.meta.url)) && read(file).includes('.dbx-kitty-card'));
    assert.deepEqual(others, [], 'no second .dbx-kitty-card rule set was added elsewhere');
});
