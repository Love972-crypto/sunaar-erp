/* Owner round, group OBG1-styles — the source half.
 *
 * Reads files only: nothing is written, no server, no browser and no
 * database. The rendered twin (computed colours, padding, the gap and the
 * scrim, in a real browser) is web/test/owner-round-styles.browser.mjs.
 *
 *   cd web && node --test test/owner-round-styles.test.mjs
 * It also runs under `npm test` in web/ with the other node suites.
 *
 * Items proved here, each an owner decision in
 * docs/implementation/OWNER_DECISIONS_2026-09-14.md:
 *   OB-01  batch 10, CLEANUP-R1-G1-FU5 — the Daily Ledger day-movement label
 *          keeps daily-ledger.css's own --space-1 / --space-2 gap, page-scoped
 *          so it beats .sov-entity's wider one whatever order the sheets load.
 *   OB-04  batch 10, DESIGN-R1-G5-FU8 — a standalone text button gets side
 *          padding; one inside a sentence or an alert keeps zero.
 *   OB-05  batch 10, DESIGN-R2-G2-FU1 — norm coverage is-high stays ink, and
 *          the approved deviation from the canvas is recorded in the CSS.
 *   OB-07  batch 10, DESIGN-R3-G2-FU6 — the shared date control is platinum
 *          on every route; the scoped white rule on /sales/* is gone and the
 *          focus ring is untouched.
 *   OB-08  batch 10, DESIGN-R3-G2-FU6 — .pill-danger and .pill-info read the
 *          semantic tokens, not literals.
 *   OB-09  batch 10, DESIGN-R4-G4-FU1 — the phone picker scrim is no longer
 *          suppressed for the /stock/norms pickers.
 *   OB-27  batch 13, CLEANUP-R2-G7-FU5 — no :focus-visible rule in shared.css
 *          reads var(--gold) or var(--gold-glow) any more, and ACCESSIBILITY.md
 *          no longer grandfathers the aliases for focus rings.
 *   OB-29  batch 13, DESIGN-R2-G5-FU8 — every shared table/section state
 *          heading, empty and error alike, is sentence case, and the rule is
 *          written down in UI_CHECKLIST.md and DESIGN.md.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const readRepo = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** CSS with every comment stripped, so a rule is never "proved" by its prose. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the first rule whose selector list is exactly `selector`. */
const rule = (css, selector) => {
    const source = code(css);
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const match = source.match(new RegExp(`(^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `rule ${selector} exists`);
    return match[2];
};
/** Every leaf rule of a stylesheet as [selectorList, declarations]. */
const leafRules = (css) => [...code(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => [m[1].trim(), m[2]]);
/** The declarations of the rule whose selector list is EXACTLY `selector`.
 *  `rule()` anchors on a newline, so it would also answer with a longer
 *  selector list that merely ENDS with the selectors asked for. */
const norm = (selector) => selector.split(',').map((part) => part.trim().replace(/\s+/g, ' ')).join(', ');
const exactRule = (css, selector) => {
    const wanted = norm(selector);
    const found = leafRules(css).filter(([list]) => norm(list) === wanted);
    assert.equal(found.length, 1, `exactly one rule for ${wanted} (found ${found.length})`);
    return found[0][1];
};

function* walkJs(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
        if (entry.isDirectory()) yield* walkJs(child);
        else if (/\.jsx?$/.test(entry.name)) yield child;
    }
}

/** Every stylesheet under web/src, as a repo-relative path. Walking the tree
 *  rather than naming sheets is what lets OB-07 say "nothing ANYWHERE paints
 *  the date control": a sheet added tomorrow is scanned without an edit here. */
function* walkCss(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
        if (entry.isDirectory()) yield* walkCss(child);
        else if (/\.css$/.test(entry.name)) yield child;
    }
}
const cssFiles = () => [...walkCss(new URL('../src/', import.meta.url))]
    .map((url) => `src/${decodeURI(url.pathname).split('/src/').pop()}`)
    .sort();

const shared = read('src/components/shared/shared.css');
const globals = read('src/styles/globals.css');
const ledger = read('src/styles/daily-ledger.css');
const stockPages = read('src/styles/stock-pages.css');

/* ── OB-01 ─────────────────────────────────────────────────────────────── */

test('OB-01: the ledger day-movement label keeps its own gap, page-scoped', () => {
    /* The span is `sov-entity ledger-flow__label` (DailyLedgerDashboard.jsx),
       and sales-overview.css gives .sov-entity a wider one-off gap. The
       override has to out-specify it, not merely follow it in load order:
       sales-overview.css comes from main.jsx and daily-ledger.css from the
       route chunk, so source order is not something this file controls. */
    const page = read('src/pages/stock/DailyLedgerDashboard.jsx');
    assert.match(page, /className="sov-entity ledger-flow__label"/, 'the label still carries both classes');
    assert.match(page, /className="page stx daily-ledger-page"/, 'the page root carries .daily-ledger-page');

    const label = rule(ledger, '.daily-ledger-page .ledger-flow__label');
    assert.match(label, /gap:\s*var\(--space-1\) var\(--space-2\)/, "the row/column pair is this file's own");
    assert.doesNotMatch(code(ledger), /(^|[}\n])\s*\.ledger-flow__label\s*\{/,
        'the unscoped selector is gone, so .sov-entity can never win on order');

    const overview = read('src/styles/sales-overview.css');
    assert.match(rule(overview, '.sov-entity'), /gap:\s*calc\(var\(--space-1\) \* 2\.25\)/,
        'the wider .sov-entity gap is still there, which is what makes the scope load-bearing');

    /* The owner decision is recorded where the rule is, not only in a report. */
    const before = ledger.slice(0, ledger.indexOf('.daily-ledger-page .ledger-flow__label'));
    assert.match(before.slice(-900), /OWNER_DECISIONS batch 10[\s\S]{0,200}CLEANUP-R1-G1-FU5/,
        'the rule cites the owner decision it comes from');

    /* daily-ledger.browser.mjs asserts this file is fully tokenised; a comment
       that spelled the gap out in pixels would break it. */
    assert.doesNotMatch(ledger, /#[0-9a-fA-F]{3,8}\b|rgba?\(|linear-gradient|--font-mono|var\(--gold|\d+px\b/,
        'daily-ledger.css stays tokenised, comments included');
});

/* ── OB-04 ─────────────────────────────────────────────────────────────── */

const INLINE_TEXT_BUTTON_RULE = [
    'p .app-button.app-button--text',
    'li .app-button.app-button--text',
    'small .app-button.app-button--text',
    '.app-field__hint .app-button.app-button--text',
    '.app-input__affix .app-button.app-button--text',
    '[role="alert"] .app-button.app-button--text',
    '[role="status"] .app-button.app-button--text',
].join(',\n');

test('OB-04: a standalone text button has side padding; one in a sentence or alert has none', () => {
    const base = rule(shared, '.app-button.app-button--text');
    assert.match(base, /padding-inline:\s*var\(--app-space-2\)/, 'the standalone hit area is padded');
    /* The rest of the variant is unchanged. */
    assert.match(base, /border:\s*0;/);
    assert.match(base, /background:\s*none;/);
    assert.match(base, /box-shadow:\s*none;/);
    assert.match(base, /color:\s*var\(--color-accent-hover\);/);

    const inline = rule(shared, INLINE_TEXT_BUTTON_RULE);
    assert.match(inline, /padding-inline:\s*var\(--space-0\)/, "inline text buttons keep today's spacing");

    /* Every text button in web/src that sits in RUNNING TEXT really is in one
       of the exception contexts: a p / li / small, a field hint, an alert or
       status region, or the AppInput affix slot. Those are the ones the CSS
       exception rule has to catch; a button that follows a sibling element is
       a standalone control and is meant to gain the padding.

       Two things this scan does NOT do by hand, because both went wrong
       before. It finds the button by its `variant="text"` attribute and then
       asks which tag OWNS that attribute, so the multi-line form
       `<AppButton\n    variant="text"` is found as well as the one-line form
       (nine sites the old `<AppButton variant="text"` literal never saw). And
       it decides "am I inside a <p>?" by counting opens against closes rather
       than by looking in a window, so a <p> or <small> that has already
       CLOSED before the button can no longer excuse it. */
    const isOpen = (before, tag) =>
        (before.match(new RegExp(`<${tag}\\b`, 'g')) || []).length
        > (before.match(new RegExp(`</${tag}>`, 'g')) || []).length;
    /* The innermost element carrying a hint / affix / alert / status marker,
       if it has not closed again before the button. */
    const openMarked = (before) => {
        let last = null;
        for (const m of before.matchAll(/<(\w+)(?=[^>]*(app-field__hint|app-input__affix|role="(?:alert|status)"))/g)) last = m;
        if (!last) return null;
        return new RegExp(`</${last[1]}>`).test(before.slice(last.index)) ? null : `<${last[1]} ${last[2]}>`;
    };
    const runningText = /(?:[a-z.,;:)]|\{' '\}|\{" "\})\s*$/;
    const offenders = [];
    const excused = [];
    let buttons = 0;
    for (const file of walkJs(new URL('../src/', import.meta.url))) {
        const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
        for (const attribute of source.matchAll(/variant="text"/g)) {
            /* The tag that owns the attribute: the last element opened before it. */
            const owner = [...source.slice(0, attribute.index).matchAll(/<([A-Za-z][\w.]*)/g)].pop();
            if (!owner || owner[1] !== 'AppButton') continue;
            buttons += 1;
            const before = source.slice(0, owner.index);
            /* Running text or a {' '} spacer immediately before the button. */
            if (!runningText.test(before.slice(-40))) continue;
            const tag = ['p', 'li', 'small'].find((name) => isOpen(before, name));
            const marked = openMarked(before);
            const affix = /suffix=\{[^}]{0,300}$/.test(before);
            if (tag || marked || affix) {
                excused.push(tag ? `<${tag}>` : affix ? 'suffix={' : marked);
                continue;
            }
            const line = source.slice(owner.index, source.indexOf('\n', owner.index));
            offenders.push(`${decodeURI(file.pathname).split('/src/')[1]}: ${line.trim().slice(0, 90)}`);
        }
    }
    assert.deepEqual(offenders, [],
        'a text button in running text outside p/li/small/.app-field__hint/[role=alert|status]/affix would now gain padding');

    /* And the empty list above is a measurement, not a scan that found no
       buttons to look at: the app really does have text buttons, a fifth of
       them really are in running text, and every kind of container in the
       exception rule is exercised by at least one of them. */
    assert.ok(buttons >= 60, `the scan found web/src's text buttons (${buttons})`);
    assert.ok(excused.length >= 20, `and inspected the ones in running text (${excused.length})`);
    for (const kind of ['<p>', '<small>']) {
        assert.ok(excused.includes(kind), `at least one text button is excused by ${kind}`);
    }
    assert.ok(excused.some((kind) => /app-field__hint|app-input__affix|suffix=\{|role="(?:alert|status)"/.test(kind)),
        'and at least one by a hint, an affix or an alert/status region');

    const before = shared.slice(0, shared.indexOf('.app-button.app-button--text {'));
    assert.match(before.slice(-1400), /OWNER_DECISIONS batch 10[\s\S]{0,400}DESIGN-R1-G5-FU8/, 'the rule cites the decision');
});

/* ── OB-05 ─────────────────────────────────────────────────────────────── */

test('OB-05: norm coverage is-high stays ink, and the canvas deviation is recorded', () => {
    const high = rule(shared, '.stock-matrix-page .ng-stack-2col .ng-row-value.ng-norm-weight.is-high');
    assert.match(high, /color:\s*var\(--color-text\)/, 'is-high is ink');
    assert.doesNotMatch(high, /warning/, 'is-high carries no warning tone');
    const fallback = rule(shared, '.stock-matrix-page .ng-stack-2col .ng-row-value.ng-norm-weight.is-fallback');
    assert.match(fallback, /color:\s*var\(--color-warning\)/, 'is-fallback keeps the warning ink');
    assert.match(fallback, /background:\s*var\(--color-warning-soft\)/, 'and the warning surface');

    const globalHigh = rule(globals, '.ng-stack .ng-norm-weight.is-high');
    assert.match(globalHigh, /color:\s*var\(--color-text\)/);
    assert.doesNotMatch(globalHigh, /warning/);
    assert.match(rule(globals, '.ng-stack .ng-norm-weight.is-fallback'), /color:\s*var\(--color-warning\)/);

    /* The decision is a CSS comment at each place a reader would look: both
       rule sites, and the norm coverage section of stock-pages.css, the file
       the owner's item named. */
    for (const [name, css, anchor] of [
        ['shared.css', shared, '.stock-matrix-page .ng-stack-2col .ng-row-value.ng-norm-weight.is-high'],
        ['globals.css', globals, '.ng-stack .ng-norm-weight {'],
    ]) {
        const before = css.slice(0, css.indexOf(anchor));
        assert.match(before.slice(-1200), /OWNER_DECISIONS batch 10[\s\S]{0,400}DESIGN-R2-G2-FU1/,
            `${name} records the approved deviation beside the rule`);
    }
    assert.match(stockPages, /OWNER_DECISIONS batch 10[\s\S]{0,200}DESIGN-R2-G2-FU1/,
        'stock-pages.css points at where the confidence tint lives and cites the decision');
});

/* ── OB-07 ─────────────────────────────────────────────────────────────── */

test('OB-07: the shared date control is platinum everywhere, with its focus ring intact', () => {
    const base = rule(globals, '.date-display-input-wrap,\n.sales-date-input-wrap');
    assert.match(base, /background:\s*var\(--color-surface-muted\)/, 'the base surface is the platinum token');

    /* No rule ANYWHERE paints another surface on the shared date control.
       The scan walks every stylesheet under web/src instead of a list of
       names, so a sheet that does not exist yet is covered without an edit
       here. A page may still set its own min-height or padding. */
    const painted = [];
    const touching = [];
    for (const file of cssFiles()) {
        for (const [selector, body] of leafRules(read(file))) {
            if (!/date-display-input-wrap|sales-date-input-wrap/.test(selector)) continue;
            if (selector.includes('::after') || selector.includes('::before')) continue;
            touching.push(file);
            const background = /(?:^|[\s;])background(?:-color)?:\s*([^;]+);/.exec(body);
            if (!background) continue;
            if (/var\(--color-surface-muted\)/.test(background[1])) continue;
            painted.push(`${file}: ${selector.split('\n').pop().trim()} -> ${background[1].trim()}`);
        }
    }
    assert.deepEqual(painted, [], 'the scoped white surface on /sales/* is gone and nothing replaced it');

    /* An empty `painted` has to be a measurement, not a scan that looked at
       nothing. Name the sheets that really do style the control today:
       src/styles/dashboard.css is the For-The-Day picker, and it is exactly
       the one a hand-written list of eight sheets left out. */
    assert.ok(cssFiles().length > 30, `the walk found web/src's stylesheets (${cssFiles().length})`);
    for (const file of ['src/styles/globals.css', 'src/components/shared/shared.css', 'src/styles/dashboard.css']) {
        assert.ok(touching.includes(file), `${file} was scanned and does carry a date-control rule`);
    }

    /* The Sales pages keep only their taller control. */
    const salesHeight = exactRule(shared, '.sales-page .date-display-input-wrap,\n.sales-page .sales-date-input-wrap');
    assert.match(salesHeight, /min-height:\s*var\(--control-height-lg\)/);
    assert.doesNotMatch(salesHeight, /background|box-shadow|border:/, 'and nothing else');
    /* .search-control is a search field, not the date control: it keeps its look. */
    const searchControl = leafRules(shared)
        .filter(([list]) => norm(list) === '.sales-page .search-control')
        .map(([, body]) => body).join('\n');
    assert.match(searchControl, /background:\s*var\(--surface\)/);

    /* "keep the focus ring". */
    const focus = rule(globals, '.date-display-input-wrap:focus-visible');
    assert.match(focus, /border-color:\s*var\(--color-focus\)/);
    assert.match(focus, /box-shadow:\s*0 0 0 4px var\(--color-focus-ring\)/);
});

/* ── OB-08 ─────────────────────────────────────────────────────────────── */

test('OB-08: .pill-danger and .pill-info read the semantic tokens, not literals', () => {
    const danger = rule(globals, '.pill-danger');
    assert.match(danger, /background:\s*var\(--color-danger-soft\)/);
    assert.match(danger, /color:\s*var\(--color-danger\)/);
    assert.doesNotMatch(danger, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'no literal left in .pill-danger');
    const info = rule(globals, '.pill-info');
    assert.match(info, /background:\s*var\(--color-info-soft\)/);
    assert.match(info, /color:\s*var\(--color-info\)/);
    assert.doesNotMatch(info, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'no literal left in .pill-info');

    /* Both pairs are defined for light AND dark, or the pills would lose the
       dark theme the old literals never followed. */
    const theme = code(read('src/styles/theme.css'));
    for (const token of ['--color-danger', '--color-danger-soft', '--color-info', '--color-info-soft']) {
        const definitions = [...theme.matchAll(new RegExp(`${token}:\\s*[^;]+;`, 'g'))];
        assert.ok(definitions.length >= 2, `${token} is defined in both themes (found ${definitions.length})`);
    }

    /* Nothing else re-declares them with a literal. */
    const relapse = [];
    for (const file of ['src/styles/globals.css', 'src/components/shared/shared.css', 'src/styles/vendors-pages.css',
        'src/styles/crm-pages.css', 'src/styles/stock-pages.css', 'src/styles/responsive-system.css']) {
        for (const [selector, body] of leafRules(read(file))) {
            if (!/\.pill-(danger|info)\b/.test(selector)) continue;
            if (/#[0-9a-f]{3,8}\b|rgba?\(/i.test(body)) relapse.push(`${file}: ${selector}`);
        }
    }
    assert.deepEqual(relapse, [], 'no page re-declares the two pills with a literal colour');
});

/* ── OB-09 ─────────────────────────────────────────────────────────────── */

const PICKER_SCRIM_RULE = [
    '.stock-matrix-page .mobile-product-picker .ss.is-open::before',
    '.stock-matrix-page .mobile-branch-switch .ss.is-open::before',
].join(',\n');

test('OB-09: the /stock/norms phone pickers are exempt from the scrim suppression', () => {
    const scrims = leafRules(globals).filter(([selector]) => /\.ss\.is-open::before/.test(selector));
    assert.equal(scrims.length, 3, 'the bottom-sheet scrim, the blanket suppression, and the scoped exemption');
    assert.equal(scrims[1][0], '.ss.is-open::before', 'the blanket suppression is still unscoped');
    assert.match(scrims[1][1], /content:\s*none !important/, 'an ordinary phone dropdown still has no scrim');
    assert.match(scrims[2][0], /\.stock-matrix-page \.mobile-product-picker \.ss\.is-open::before/);
    assert.match(scrims[2][0], /\.stock-matrix-page \.mobile-branch-switch \.ss\.is-open::before/);
    assert.match(scrims[2][1], /content:\s*""\s*!important/, 'the exemption puts the scrim back');
    assert.ok(code(globals).indexOf('.ss.is-open::before { content: none')
        < code(globals).indexOf('.stock-matrix-page .mobile-product-picker .ss.is-open::before'),
        'and it comes after the rule it overrides');

    /* What it re-enables is the shared scrim, not a new literal. */
    assert.match(rule(shared, PICKER_SCRIM_RULE),
        /background:\s*color-mix\(in srgb, var\(--color-neutral-950\) 50%, transparent\)/,
        'the picker scrim is still the one shared scrim recipe');
});

/* ── OB-27 ─────────────────────────────────────────────────────────────── */

/* The four var(--gold*) reads that sit in a :focus-visible rule but were
   OUTSIDE the owner's twelve, and therefore stay: three that go through the
   literal fallback form and one payment-method colour. Listing them makes an
   empty violation list a measurement rather than an accident of the regex. */
const FOCUS_ALIAS_EXCEPTIONS = [
    ['.kpi-card--clickable:focus-visible', 'var(--gold, #c8a15a)'],
    ['.sales-page.payments-page .payment-rank-row.is-clickable:focus-visible', 'var(--gold-deep)'],
    ['.vo-kpi:focus-visible', 'var(--gold, #c8a15a)'],
    ['.vp-card:focus-visible', 'var(--gold, #c8a15a)'],
];

const SORT_FILTER_STATIC = [
    '.sales-page .sales-sort-filter .entity-filter__trigger:hover',
    '.sales-page .sales-sort-filter .entity-filter__trigger.is-active',
].join(',\n');
const SALES_CARD_HOVER = [
    '.sales-page .sales-breakdown-card.is-clickable:hover',
    '.sales-page .sales-drill-card.is-clickable:hover',
    '.sales-page .sales-showroom-card:hover',
    '.sales-page .sales-showroom-card:focus-within',
    '.sales-page .sales-rso-card.is-clickable:hover',
].join(',\n');
const SALES_CARD_FOCUS = [
    '.sales-page .sales-breakdown-card.is-clickable:focus-visible',
    '.sales-page .sales-drill-card.is-clickable:focus-visible',
    '.sales-page .sales-rso-card.is-clickable:focus-visible',
].join(',\n');

test('OB-27: no :focus-visible rule in shared.css still reads var(--gold) or var(--gold-glow)', () => {
    const focusRules = leafRules(shared).filter(([selector]) => selector.includes(':focus-visible'));
    assert.ok(focusRules.length >= 14, `the walk found the focus rules (${focusRules.length})`);

    const violations = focusRules
        .filter(([, body]) => /var\(--gold\)|var\(--gold-glow\)/.test(body))
        .map(([selector]) => selector.split('\n').pop().trim());
    assert.deepEqual(violations, [], "every one of the owner's twelve moved to the --color-focus pair");

    /* They moved to the right pair, not to nothing. */
    for (const selector of ['.app-pagination__btn:focus-visible', '.entity-filter__trigger:focus-visible',
        '.entity-filter-chip:focus-visible', '.entity-card__head:focus-visible',
        '.org-metric-card:focus-visible', '.org-dashboard-link:focus-visible',
        '.sales-page .sales-daily-row__head:focus-visible', '.sales-page .sales-trend-toggle:focus-visible']) {
        assert.match(rule(shared, selector), /var\(--color-focus\)/, `${selector} outlines with --color-focus`);
    }
    assert.match(rule(shared, '.entity-filter__close:focus-visible,\n.entity-filter__search-clear:focus-visible'),
        /var\(--color-focus\)/);
    assert.match(rule(shared, '.app-pagination__btn:focus-visible'), /var\(--color-focus-ring\)/);
    assert.match(rule(shared, '.sales-page .sales-trend-card:focus-visible'), /var\(--color-focus-ring\)/);

    /* The two grouped rules were split, so :hover / .is-active / :focus-within
       kept their gold exactly as the owner required. */
    assert.match(rule(shared, SORT_FILTER_STATIC), /var\(--gold\) 46%/,
        '.entity-filter__trigger.is-active still reads var(--gold)');
    assert.match(rule(shared, '.sales-page .sales-sort-filter .entity-filter__trigger:focus-visible'),
        /var\(--color-focus\) 46%/, 'only its focus line darkened');
    assert.match(rule(shared, SALES_CARD_HOVER), /var\(--gold-glow\)/, 'the hover glow is untouched');
    assert.match(rule(shared, SALES_CARD_FOCUS), /var\(--color-focus-ring\)/);

    /* The four the owner left out are still exactly those four. */
    const remaining = focusRules
        .flatMap(([selector, body]) => [...new Set(body.match(/var\(--gold(?:-[a-z]+)?(?:,\s*#[0-9a-f]{6})?\)/gi) || [])]
            .filter((token) => !token.startsWith('var(--gold-soft'))
            .map((token) => [selector.split('\n').pop().trim(), token]));
    remaining.sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
    assert.deepEqual(remaining, FOCUS_ALIAS_EXCEPTIONS,
        "the only --gold* left in a :focus-visible rule are the four outside the owner's twelve");
});

test('OB-27: ACCESSIBILITY.md no longer grandfathers the aliases for focus rings', () => {
    const doc = readRepo('docs/design-system/ACCESSIBILITY.md');
    const section = doc.slice(doc.indexOf('box-shadow: 0 0 0 4px var(--color-focus-ring)'), doc.indexOf('- Use `:focus-visible`'));
    assert.ok(section.length > 200, 'the focus-ring paragraph is found');
    assert.doesNotMatch(section, /remain only as compatibility aliases for\s*\n?existing CSS/,
        'the "compatibility aliases for existing CSS" wording is gone');
    assert.match(section, /CLEANUP-R2-G7-FU5/, 'it cites the owner decision');
    assert.match(section, /never for a focus ring/i, 'it says what the aliases may still be used for');
    assert.match(section, /var\(--gold, #c8a15a\)/, 'and it names the reads that were left outside the twelve');
});

/* ── OB-29 ─────────────────────────────────────────────────────────────── */

/* Words that keep their capitals inside a sentence-case heading. */
const PROPER = new Set(['Kitty', 'RSO', 'RSOs', 'FTD', 'MTD', 'PJWS', 'Excel', 'CSV', 'XLSX', 'KHO', 'N18',
    'WhatsApp', 'Google', 'Sunaar', 'ID', 'IDs', 'IST', 'AI', 'MIS', 'QA', 'PCS']);
/** The words after the first that are capitalised and are not proper nouns. */
const strayCapitals = (heading) => heading.split(/[\s/·—–-]+/).filter(Boolean).slice(1)
    .filter((word) => /^[A-Z]/.test(word) && !PROPER.has(word.replace(/[^A-Za-z]/g, '')));

test('OB-29: every shared table/section state heading is sentence case', () => {
    const table = read('src/components/shared/AppDataTable.jsx');
    const card = read('src/components/shared/SectionCard.jsx');

    /* The error heading AppDataTable renders itself. */
    const error = /<h3>([^<]+)<\/h3>/.exec(table);
    assert.ok(error, 'AppDataTable renders its error heading');
    assert.equal(error[1], 'Could not load records', 'the case changed, the wording did not');

    const headings = [
        ['AppDataTable error heading', error[1]],
        ['AppDataTable emptyTitle', /emptyTitle\s*=\s*'([^']+)'/.exec(table)?.[1]],
        ['SectionCard errorTitle', /errorTitle\s*=\s*'([^']+)'/.exec(card)?.[1]],
        ['SectionCard emptyTitle', /emptyTitle\s*=\s*'([^']+)'/.exec(card)?.[1]],
    ];
    const offenders = [];
    for (const [name, heading] of headings) {
        assert.ok(heading, `${name} is found`);
        const stray = strayCapitals(heading);
        if (stray.length) offenders.push(`${name}: "${heading}" (${stray.join(', ')})`);
    }
    assert.deepEqual(offenders, [], 'a shared state heading is still Title Case');

    /* strayCapitals is doing real work, not passing everything. */
    assert.deepEqual(strayCapitals('Could Not Load Records'), ['Not', 'Load', 'Records']);
    assert.deepEqual(strayCapitals('No Kitty accounts in this scope'), []);

    /* The wording, the meaning and the components did not change with the case. */
    assert.match(table, /emptyTitle = 'No records yet'/);
    assert.match(table, /emptyMessage = 'Records will appear here when they are available\.'/);
    assert.match(card, /errorTitle = 'Could not load this section'/);
    assert.match(card, /emptyTitle = 'Nothing to show'/);
});

test('OB-29: no screen is left mixed — every state heading in web/src is sentence case', () => {
    /* The owner's sentence is "Apply it in one pass so no screen is left
       mixed", and a heading a PAGE passes is what the screen shows, so the
       shared components being clean is not enough on its own. Two shapes
       carry a state heading:
         - the emptyTitle / errorTitle props, including the ternary form
           emptyTitle={filtered ? 'No admins match these filters' : 'No admins yet'};
         - a hand-rolled <h2>/<h3>/<h4>/<strong> heading inside a state block.
       Both are scanned here, so a Title-Case heading added tomorrow fails
       this test on the screen it was added to.

       Four shapes were missed on the first sweep and each cost a screen, so
       each is covered explicitly now: the OBJECT-PROPERTY form
       `emptyTitle: 'No sale bills'` in Customer360's table configs; a
       heading holding an expression, `<h2>{filtered ? 'A' : 'B'}</h2>`; a
       heading passed POSITIONALLY to a local helper (OrgDashboard's
       `distribution(rows, key, 'No categories yet')`); and one renamed on
       its way to the prop (BelowProductNormSection builds `{title}` and
       passes `emptyTitle={empty.title}`). The last two cannot be found by
       shape, so they are named in BY_HAND below and asserted to still be
       there — if one is renamed or moved, this test fails rather than
       quietly stopping to check it. */
    const BY_HAND = [
        ['src/pages/org/OrgDashboard.jsx', ['No employee users yet', 'No categories yet']],
        ['src/pages/stock/components/BelowProductNormSection.jsx', ['No product PCS norms configured']],
    ];
    const attributeValue = (source, from) => {
        if (source[from] === '"') return source.slice(from, source.indexOf('"', from + 1) + 1);
        if (source[from] !== '{') return '';
        let depth = 0;
        for (let i = from; i < source.length; i += 1) {
            if (source[i] === '{') depth += 1;
            else if (source[i] === '}') { depth -= 1; if (depth === 0) return source.slice(from, i + 1); }
        }
        return '';
    };

    const offenders = [];
    let scanned = 0;
    for (const file of walkJs(new URL('../src/', import.meta.url))) {
        const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
        const name = decodeURI(file.pathname).split('/src/')[1];
        const check = (heading, where) => {
            scanned += 1;
            const stray = strayCapitals(heading);
            if (stray.length) offenders.push(`${name} ${where}: "${heading}" (${stray.join(', ')})`);
        };
        /* `emptyTitle=` (a JSX attribute) and `emptyTitle:` (an object key). */
        for (const match of source.matchAll(/\b(emptyTitle|errorTitle)\s*[=:]\s*/g)) {
            const value = attributeValue(source, match.index + match[0].length);
            const line = source.slice(0, match.index).split('\n').length;
            const text = value || source.slice(match.index + match[0].length).split('\n')[0];
            for (const quoted of text.matchAll(/'([^'\n]+)'|"([^"\n]+)"/g)) {
                const heading = quoted[1] ?? quoted[2];
                if (/[A-Za-z]/.test(heading)) check(heading, `${match[1]} line ${line}`);
            }
        }
        for (const match of source.matchAll(/<(h2|h3|h4|strong)>([^<]*)<\/\1>/g)) {
            const body = match[2];
            const line = source.slice(0, match.index).split('\n').length;
            /* A heading may hold an expression: take every string in it. */
            const texts = body.includes('{')
                ? [...body.matchAll(/'([^'\n]+)'|"([^"\n]+)"/g)].map((q) => q[1] ?? q[2])
                : [body.trim()];
            for (const heading of texts) {
                /* Only the state headings; a section title is not this rule. */
                if (!/^(No |Could not |Could Not |Nothing |Not |Unable )/i.test(heading)) continue;
                check(heading, `<${match[1]}> line ${line}`);
            }
        }
        for (const [named, headings] of BY_HAND) {
            if (named !== name.replace(/^/, 'src/')) continue;
            for (const heading of headings) {
                assert.ok(source.includes(heading),
                    `${named} still carries the hand-listed state heading "${heading}"`);
                check(heading, 'by hand');
            }
        }
    }
    assert.deepEqual(offenders, [], 'a state heading is still Title Case, so a screen is mixed');
    /* And the empty list is a measurement: the app really does have state
       headings, and the shared components are only a handful of them. */
    assert.ok(scanned >= 150, `the scan read web/src's state headings (${scanned})`);
});

test('OB-29: the heading-case rule is written down where the project keeps its rules', () => {
    for (const name of ['UI_CHECKLIST.md', 'DESIGN.md']) {
        const doc = readRepo(name);
        assert.match(doc, /sentence case/i, `${name} states the case rule`);
        assert.match(doc, /No admins yet/, `${name} gives the owner's empty-state example`);
        assert.match(doc, /Could not load records/, `${name} gives the owner's error-state example`);
        assert.match(doc, /Kitty, RSO, FTD, PJWS, Excel/, `${name} keeps the proper-noun exception`);
        assert.match(doc, /batch 13/, `${name} cites the owner decision`);
    }
});
