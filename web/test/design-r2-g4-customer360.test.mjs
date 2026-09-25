/* Design cleanup DESIGN-R2-G4 — Customer 360 display rules that do not need
 * a browser. Nothing is written to disk and no network is used.
 *
 *   D-Customer-360-profile-web-7  money in KPI values and table cells is full
 *     Indian-grouped rupees ("₹3,24,300", "−₹18,500"), zero is "₹0" (never
 *     "−₹0") and missing is "Unavailable" (fullRs(null) alone would print ₹0);
 *     calendar dates are DD-Mon-YYYY through the shared prettyDate, never the
 *     en-IN "Sept"; a KPI time reads "16-Sep 11:30" (the year only when it
 *     is not the as-of year).
 *   D-Customer-360-profile-web-8  source codes read in sentence case
 *     ("no_answer" → "No answer"), empty stays "Not recorded"; the page maps
 *     categories to their owner names with a category-token swatch.
 *   D-Customer-360-profile-web-3  "Overdue N days" counts whole IST days from
 *     the due time to the as-of time.
 *   D-Customer-360-profile-web-4 / -9 / -10 / -12 / -13 and
 *   D-Calling-workspace-mobile-9  the stylesheet rules: compact and danger KPI
 *     values, 24px chips and status pills that wrap, provenance chips on the
 *     ice tokens, category swatches on the category tokens, and 44px links on
 *     phones (the call panel's Open Customer 360 included).
 * The Customer 360 page itself is compiled with the repo's esbuild so a
 * syntax or import error fails here, before any browser run.
 *
 *   node --test web/test/design-r2-g4-customer360.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import {
    customerCalendarDate, customerDate, customerDayMonth, customerIstDay, customerMoneyExact, customerOverdueDays, customerShortStamp, customerStatus,
} from '../src/pages/crm/components/customerDisplay.js';
import { prettyDate } from '../src/utils/numberFormat.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const read = (file) => fs.readFileSync(path.join(web, file), 'utf8');
const displayUrl = pathToFileURL(path.join(web, 'src/pages/crm/components/customerDisplay.js')).href;

test('web-7: full Indian-grouped rupees; a return keeps its minus; zero is ₹0; missing is "Unavailable"', () => {
    assert.equal(customerMoneyExact('324300.00'), '₹3,24,300');
    assert.equal(customerMoneyExact(81075), '₹81,075');
    assert.equal(customerMoneyExact('112000'), '₹1,12,000');
    assert.equal(customerMoneyExact('14280000'), '₹1,42,80,000');
    assert.equal(customerMoneyExact(-18500), '−₹18,500');
    assert.equal(customerMoneyExact('-18500.00'), '−₹18,500');
    for (const zero of [0, '0', '0.00', -0, '-0', '-0.2']) assert.equal(customerMoneyExact(zero), '₹0', `zero ${String(zero)}`);
    for (const missing of [null, undefined, '', 'not a number', Number.NaN]) assert.equal(customerMoneyExact(missing), 'Unavailable', `missing ${String(missing)}`);
    /* Paise are rounded for display only (the exact figure is the tooltip). */
    assert.equal(customerMoneyExact('81075.49'), '₹81,075');
    assert.equal(customerMoneyExact('81075.50'), '₹81,076');
    assert.doesNotMatch(customerMoneyExact(123456), /[KLkl]\b|Cr/, 'never a compact K / L / Cr figure');
});

test('web-7: calendar dates are DD-Mon-YYYY through prettyDate, never "Sept"', () => {
    assert.equal(customerCalendarDate('2023-04-04'), '04-Apr-2023');
    assert.equal(customerCalendarDate('2026-09-14'), '14-Sep-2026');
    assert.equal(customerCalendarDate('2026-09-14T00:00:00Z'), '14-Sep-2026', 'a DATE keeps its day');
    for (let month = 1; month <= 12; month += 1) {
        const day = `2026-${String(month).padStart(2, '0')}-15`;
        assert.equal(customerCalendarDate(day), prettyDate(day));
        assert.match(customerCalendarDate(day), /^\d{2}-[A-Z][a-z]{2}-\d{4}$/);
    }
    for (const bad of [null, undefined, '', '14 Sep 2026', '2026-13-01', '2026-00-10', 20260914]) {
        assert.equal(customerCalendarDate(bad), '—', `bad ${String(bad)}`);
    }
    assert.equal(customerDayMonth('1900-09-20'), '20-Sep', 'an occasion without a real year');
    assert.equal(customerDayMonth(null), '—');
});

test('web-7: a KPI time reads "16-Sep 11:30" in India time, with the year only when it differs', () => {
    const asOf = '2026-09-14T06:00:00Z';
    assert.equal(customerShortStamp('2026-09-16T06:00:00Z', asOf), '16-Sep 11:30');
    assert.equal(customerShortStamp('2026-09-13T18:30:00Z', asOf), '14-Sep 00:00', 'IST midnight, 24-hour');
    assert.equal(customerShortStamp('2099-08-16T06:00:00Z', asOf), '16-Aug-2099 11:30', 'another year keeps its year');
    assert.equal(customerShortStamp('2026-12-31T18:45:00Z', asOf), '01-Jan-2027 00:15', 'the year rolls in IST');
    assert.equal(customerShortStamp(null, asOf), '—');
    assert.equal(customerShortStamp('not a date', asOf), '—');
    /* The shared stamp keeps its DD-Mon-YYYY · HH:mm shape (DESIGN-R1-G4). */
    assert.equal(customerDate('2026-09-16T06:00:00Z', true), '16-Sep-2026 · 11:30');
});

test('web-8: source codes read in sentence case; empty stays "Not recorded"', () => {
    const cases = {
        no_answer: 'No answer', kitty_payment_promised: 'Kitty payment promised', satisfied: 'Satisfied', wished: 'Wished', outbound: 'Outbound',
        assigned: 'Assigned', open: 'Open', completed: 'Completed', kitty_follow_up: 'Kitty follow up', manual_follow_up: 'Manual follow up',
        qualifying: 'Qualifying', running: 'Running', gold: 'Gold',
    };
    for (const [code, label] of Object.entries(cases)) assert.equal(customerStatus(code), label, code);
    assert.equal(customerStatus('Already Sentence'), 'Already Sentence', 'an existing capital is kept');
    for (const empty of [null, undefined, '', '   ', 0, false]) assert.equal(customerStatus(empty), 'Not recorded', `empty ${String(empty)}`);
});

test('web-3: "Overdue N days" counts whole IST days from the due time to the as-of time', () => {
    /* Due 12-Sep 18:00 IST, as of 14-Sep 11:30 IST → 2 days (the canvas). */
    assert.equal(customerOverdueDays('2026-09-12T12:30:00Z', '2026-09-14T06:00:00Z'), 2);
    assert.equal(customerOverdueDays('2026-09-14T01:00:00Z', '2026-09-14T06:00:00Z'), 0, 'due earlier the same IST day');
    /* 18:29 UTC is 23:59 IST; 18:30 UTC is the next IST day. */
    assert.equal(customerOverdueDays('2026-09-13T18:29:00Z', '2026-09-13T18:30:00Z'), 1);
    assert.equal(customerIstDay('2026-09-13T18:30:00Z'), '2026-09-14');
    assert.equal(customerOverdueDays(null, '2026-09-14T06:00:00Z'), null);
    assert.equal(customerOverdueDays('2026-09-12T12:30:00Z', null), null);
});

test('the display helpers do not depend on the browser time zone', () => {
    const script = `const d = await import(${JSON.stringify(displayUrl)});
process.stdout.write(JSON.stringify([
    d.customerShortStamp('2026-09-13T18:30:00Z', '2026-09-14T06:00:00Z'),
    d.customerCalendarDate('2026-09-14'),
    d.customerOverdueDays('2026-09-12T12:30:00Z', '2026-09-14T06:00:00Z'),
]));`;
    for (const tz of ['Pacific/Auckland', 'America/Los_Angeles', 'UTC']) {
        const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
            env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TZ: tz },
            encoding: 'utf8',
        });
        assert.equal(run.status, 0, `${tz}: ${run.stderr}`);
        assert.deepEqual(JSON.parse(run.stdout), ['14-Sep 00:00', '14-Sep-2026', 2], tz);
    }
});

/* ─── Stylesheet rules ────────────────────────────────────────────────── */
const kpiCss = read('src/anvatrix/kpi-bridge.css');
const c360Css = read('src/anvatrix/crm-bridge.css');
const rule = (css, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`(?:^|[}\\s,])${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css);
    return match ? match[1] : null;
};
const phoneBlock = (css) => {
    const start = css.indexOf('@media (max-width: 767px)');
    assert.ok(start >= 0, 'a phone block exists');
    let depth = 0;
    for (let i = css.indexOf('{', start); i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        if (css[i] === '}') { depth -= 1; if (depth === 0) return css.slice(start, i + 1); }
    }
    return css.slice(start);
};

test('web-4: KPI value modifiers — compact at --fs-2xl, danger and muted values', () => {
    assert.match(rule(kpiCss, '.kpi--compact .kpi__value') || '', /font-size:\s*var\(--fs-2xl\)/);
    assert.match(rule(kpiCss, '.kpi--value-danger .kpi__value') || '', /color:\s*var\(--danger\)/);
    assert.match(rule(kpiCss, '.kpi--value-muted .kpi__value') || '', /color:\s*var\(--ink-muted\)/);
});

/* PREMISE CHANGE, stated openly (24-Sep-2026). The Cursor rebuild (724b0c0)
   deleted pages/crm/Customer360.css and moved the page onto the Anvatrix
   layer: a segment chip and a status pill are now the Anvatrix `ax-list-meta`
   word (anvatrix/design/bundle.css) with an inline theme-token colour, and the
   category label no longer carries a colour swatch. The .customer360-chip /
   .customer360-status / .customer360-category rules these two tests read do
   not exist anywhere any more, so asserting their 24px geometry would test
   nothing. What is still asserted is every rule that is about meaning, not
   geometry: the chip row wraps, tones come only from theme tokens, warn and
   bad read as warning and danger, gold never tones a chip (OQ-18), nothing is
   upper-cased, chips are not stretched to 44px on phones, and a category
   reads as the owner's name. The dropped category swatch (DESIGN-R2-G4
   web-8) is reported to the design owner rather than silently re-added. */
test('web-9 / web-10 / web-13: chips and pills that wrap, toned with theme tokens', () => {
    const chips = rule(c360Css, '.customer360-chips');
    assert.match(chips, /flex-wrap:\s*wrap/, 'the chip row wraps at every width');
    const source = read('src/pages/crm/Customer360.jsx');
    const block = (name) => {
        const at = source.indexOf(`const ${name} = {`);
        assert.ok(at >= 0, `${name} exists`);
        return source.slice(at, source.indexOf('};', at));
    };
    const chipTones = block('CHIP_TONE_STYLE');
    const statusTones = block('STATUS_TONE_STYLE');
    assert.match(chipTones, /warn:\s*\{ color: 'var\(--warning\)' \}/);
    assert.match(chipTones, /bad:\s*\{ color: 'var\(--danger\)' \}/);
    assert.match(statusTones, /'is-bad':\s*\{ color: 'var\(--danger\)' \}/);
    for (const tones of [chipTones, statusTones]) {
        for (const color of tones.matchAll(/color:\s*'([^']+)'/g)) {
            assert.match(color[1], /^var\(--[a-z-]+\)$/, `a chip tone is a theme token: ${color[1]}`);
        }
        assert.doesNotMatch(tones, /--color-accent|--gold/, 'gold stays for actions (OQ-18)');
    }
    assert.match(source, /const Chip = \([^)]*\) =>\s*<span className="ax-list-meta" style=\{CHIP_TONE_STYLE\[tone\]\}/);
    assert.match(source, /const StatusChip = \([^)]*\) =>\s*<span className="ax-list-meta" style=\{STATUS_TONE_STYLE\[tone\]\}/);
    assert.doesNotMatch(c360Css, /\.customer360-chips[^{]*\{[^}]*text-transform:\s*uppercase/);
    const phone = phoneBlock(c360Css);
    assert.doesNotMatch(phone, /\.customer360-chip[^{]*\{[^}]*min-height:\s*var\(--touch-target/, 'chips are not stretched to 44px on phones');
});

test('web-8: categories read as the owner names', () => {
    const source = read('src/pages/crm/Customer360.jsx');
    const at = source.indexOf('const CATEGORY_LABELS = {');
    const labels = source.slice(at, source.indexOf('};', at));
    assert.match(labels, /'gold-plain': \{ label: 'Gold plain'/);
    assert.match(labels, /pjws: \{ label: 'PJWS', sub: 'Antique \/ PJWS'/, 'Antique and PJWS are one category');
    assert.match(labels, /antique: \{ label: 'PJWS', sub: 'Antique \/ PJWS'/);
    assert.match(labels, /'diamond-jewellery': \{ label: 'Diamond'/);
    assert.match(labels, /others: \{ label: 'Others'/);
    /* An unknown code is read out, never dropped. */
    assert.match(source, /if \(!category\) return <span>\{customerStatus\(value\)\}<\/span>;/);
});

test('web-12 / calling mobile-9: every link on a phone is a 44px target', () => {
    const phone = phoneBlock(c360Css);
    const match = /([^{}]*)\{\s*display:\s*inline-flex;\s*align-items:\s*center;\s*min-height:\s*var\(--touch-target\);\s*\}/.exec(
        phone.slice(phone.indexOf('.customer360-page .customer360-note .customer360-link')),
    );
    assert.ok(match, 'one 44px rule for the phone links');
    for (const selector of [
        '.customer360-page .customer360-note .customer360-link',
        '.customer360-page .mobile-data-card .customer360-link',
        '.customer360-ownership__actions .customer360-link',
        '.customer360-detail .customer360-link',
    ]) assert.ok(match[1].includes(selector), selector);
    assert.match(rule(c360Css, '.customer360-ownership__actions') || '', /flex-wrap:\s*wrap/, 'the record actions wrap');
});

test('the Customer 360 page compiles, and uses the shared formatters and chips', () => {
    const { buildSync } = createRequire(import.meta.url)('esbuild');
    const result = buildSync({
        entryPoints: [path.join(web, 'src/pages/crm/Customer360.jsx')],
        bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic', logLevel: 'silent',
        loader: { '.css': 'empty', '.jsx': 'jsx', '.js': 'jsx', '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty', '.woff2': 'empty' },
    });
    assert.equal(result.errors.length, 0);
    const source = read('src/pages/crm/Customer360.jsx');
    assert.doesNotMatch(source, /new Intl\.DateTimeFormat\('en-IN', \{ day: '2-digit', month: 'short'/, 'no en-IN "Sept" calendar formatter');
    assert.doesNotMatch(source, /ScopeChip|entity-active-filters|stock-risk-pill/, 'no borrowed filter or stock chip');
    assert.doesNotMatch(source, /window\.confirm/);
    assert.match(source, /const money = \(value\) => present\(value\)\s*\n\s*\? <span title=\{customerMoneyFull\(value\)\}>\{customerMoneyExact\(value\)\}<\/span>\s*\n\s*: MISSING\.noData;/);
    assert.match(source, /title="Current"/, 'the Current card title is plain');
});
