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
const dashboardCss = read('src/styles/dashboard.css');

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

test('the phone Kitty card accepts `compact` and the Sales Dashboard passes it from the shared hook', () => {
    /* OB-26 (owner batch 13, DESIGN-R2-G1-FU10) step (3): both dashboards mount
       the SAME KittyMtd - one implementation, one figure - and KittyOverview is
       GONE, so the old second card cannot come back by accident. */
    assert.match(kittyMtd(), /^export const KittyMtd = \(\{ targets, kittyHead, compact = false \}\) => \{/,
        'compact is an explicit prop, defaulting to the desktop shape');
    assert.doesNotMatch(parts, /KittyOverview/, 'the retired second Kitty card is deleted, not merely unmounted');
    assert.match(salesDashboard, /<KittyMtd targets=\{targets\} kittyHead=\{kittyHead\} compact=\{compact\} \/>/,
        'the Sales Dashboard passes compact');
    assert.match(dashboard, /<KittyMtd targets=\{tva\} kittyHead=\{kittySummary\} compact=\{compact\} \/>/,
        'and the Main Dashboard mounts the very same component');
    assert.match(salesDashboard, /const compact = useCompactView\(\);/, 'from the shared viewport hook');
    assert.match(salesDashboard, /useCompactView,?\n\} from '\.\.\/\.\.\/components\/shared\/index\.js';/,
        'imported from the shared barrel, not redefined here');
    /* Part 1 of the item: the breakpoint is never copied again. */
    assert.doesNotMatch(salesDashboard, /matchMedia\(/, 'SalesDashboard keeps no private media query of its own');
});

test('the compact branch is ONE .dbx-kitty-card with the gross-new headline and four fields', () => {
    const branch = compactBranch();

    assert.match(branch, /<MobileDataCard className="dbx-kitty-card"/, 'one card, the shared Kitty card class');
    /* RETARGETED: KittyMtd builds the disclosure once, in a `const` shared by
       both widths, so its compact branch holds exactly ONE MobileDataCard
       (KittyOverview repeated the disclosed card inside the branch, which is
       why this used to read 2). The disclosed source-fields card is asserted in
       the disclosure test below. Still never four stacked cards. */
    assert.equal((branch.match(/<MobileDataCard\b/g) || []).length, 1,
        'one card in the branch — never four stacked cards');
    assert.match(branch, /\{disclosure\}/, 'and the shared disclosure is rendered after it');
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
    /* RETARGETED: the shared card states the meaning in `linkedLabel`, and only
       when the API says the source is available, and carries the "already
       counted in invoice sales" note with the amount — stricter than the old
       bare amount, because a reader cannot add the figure to Total Sales twice. */
    assert.match(branch, /label: linkedLabel,\n\s+value: linkedAvailable\n/,
        'D-Main-Dashboard-mobile-39-7: the meaning is in the label');
    assert.match(kittyMtd(), /const linkedLabel = linkedAvailable \? 'Redeemed into bills' : 'Linked invoice sales';/,
        'and only when the source is available');
    assert.match(branch, /\$\{moneyText\(linked\.value\)\} · \$\{linkedNote\}/, 'the provenance travels with the amount');
    assert.match(branch, /: linkedValue \}/, 'and an unavailable source reads its own reason, never a figure');
    assert.match(branch, /label: 'Showrooms with Kitty records', value: showroomsText/);

    /* Nothing missing is shown as a zero. */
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

test('the desktop Kitty shape is four cards in .dbx-kitty, and the chip renders at both widths', () => {
    const body = kittyMtd();
    const desktop = body.slice(body.lastIndexOf('\n    return ('));
    assert.match(desktop, /<ResponsiveGrid mobile=\{1\} tablet=\{2\} desktop=\{4\} className="dbx-kitty">/);
    /* RETARGETED: the shared card's four desktop cards are KpiCards (the Main
       Dashboard's shape); the retired KittyOverview used MobileDataCards. Four
       cards either way, and the count is still pinned. */
    assert.equal((desktop.match(/<KpiCard\b/g) || []).length, 4, 'the four desktop cards are still there');
    assert.equal((desktop.match(/<MobileDataCard\b/g) || []).length, 0, 'and none of them is a phone card');
    for (const label of ['Gross new Kitty value', 'New accounts opened', 'Collection · collection_value', '{linkedLabel}']) {
        assert.ok(desktop.includes(label), `${label} still renders on the desktop shape`);
    }
    /* RETARGETED: the provenance chip is written ONCE now, in `const chips`,
       and rendered by both branches — stronger than the old "twice in the
       source" count, because two copies can no longer drift. The "not added to
       Total Sales" note moved out of this component onto the two pages' Kitty
       section headers, so it is pinned there instead of being lost. */
    assert.equal((body.match(/data-kitty-synced=/g) || []).length, 1, 'the Kitty provenance chip is written once');
    assert.equal((body.match(/\{chips\}/g) || []).length, 2, 'and rendered at both widths');
    for (const page of [dashboard, salesDashboard]) {
        assert.match(page, /right=\{<span className="dbx-chip">Not added to Total Sales<\/span>\}/,
            'each dashboard states that Kitty is not added to Total Sales');
    }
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
        assert.ok(dashboardCss.includes(selector), `${selector} is already declared in dashboard.css`);
    }
    /* Those classes exist only in dashboard.css, so one rule serves both pages. */
    const others = ['src/components/shared/shared.css', 'src/components/sales/sales-reporting-filters.css']
        .filter((file) => read(file).includes('.dbx-kitty-card'));
    assert.deepEqual(others, [], 'no second .dbx-kitty-card rule set was added elsewhere');
});
