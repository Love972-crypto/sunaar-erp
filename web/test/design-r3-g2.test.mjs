/* DESIGN-R3-G2: approved-canvas deviations fixed in the Calling workspace
 * (Customer Follow-ups), the Customer 360 card headers and the selected-state
 * palette of tabs, segments and option chips. Reads source files only; nothing
 * is written to disk and no server or browser is started.
 *   node --test web/test/design-r3-g2.test.mjs
 *
 * Items proved here:
 *   D-Calling-workspace-deskto-6   chip semantics: green only for a reached
 *                                  call; every neutral fact on the page chip.
 *   D-Calling-workspace-deskto-8   the customer's name is a 22px h2 and Open
 *                                  Customer 360 a 44px secondary button; the
 *                                  reason row reads workflow · source · due.
 *   D-Calling-workspace-mobile-3   selected options and tabs are ink, not gold.
 *   D-Calling-workspace-mobile-6   Dial on phone is the dial card's primary.
 *   D-tokens-6                     selected tabs, segments and option chips in
 *                                  ink across targets, advance orders and the
 *                                  confirm dialog.
 *   D-Customer-360-profile-web-15  a card's sub drops under its title at 390px.
 *   D-Calling-workspace-mobile-12  coverage notices wear the provenance ice.
 *   D-Calling-workspace-mobile-14  one label style for date and time fields.
 *   D-Calling-workspace-deskto-14  the page keeps the name "Customer
 *                                  Follow-ups" (owner decision, 19-Sep).
 *   D-tokens-15 (part)             no monospace stack is declared and the
 *                                  Oswald pin covers form controls and code
 *                                  elements only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** CSS with comments stripped, so a token named in prose never passes a test. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** JSX with both comment forms stripped, for the same reason. */
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** Declarations of every rule whose selector list is exactly `selector`. */
const allRules = (css, selector) => [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
const rules = (css, selector) => {
    const found = allRules(css, selector);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};
/** The body of the first @media block whose condition matches `query`. */
const media = (css, query) => {
    const body = code(css);
    const at = body.indexOf(`@media ${query}`);
    assert.ok(at >= 0, `@media ${query} exists`);
    let depth = 0;
    for (let i = body.indexOf('{', at); i < body.length; i += 1) {
        if (body[i] === '{') depth += 1;
        else if (body[i] === '}') {
            depth -= 1;
            if (depth === 0) return body.slice(body.indexOf('{', at) + 1, i);
        }
    }
    throw new Error(`@media ${query} is not closed`);
};

const c360Css = read('src/pages/crm/Customer360.css');
const followUps = read('src/pages/crm/CustomerFollowUps.jsx');
const globals = read('src/styles/globals.css');
const shell = read('src/styles/shell.css');
const targets = read('src/styles/targets.css');
const targetsPages = read('src/styles/targets-pages.css');
const targetDashboard = read('src/pages/targets/TargetDashboard.css');
const advanceOrders = read('src/styles/advance-orders.css');
const sidebar = read('src/components/Sidebar.jsx');
const dateField = read('src/components/ui/DateDisplayField.jsx');

/* ── D-Calling-workspace-deskto-6: chip semantics and palette ─────────── */

test('D-Calling-workspace-deskto-6: the page has its own chip classes, green only for a reached call', () => {
    const neutral = rules(c360Css, '.customer360-chip');
    assert.match(neutral, /background:\s*var\(--color-surface-inset\)/, 'a neutral chip is the platinum inset');
    assert.match(neutral, /color:\s*var\(--color-text-soft\)/);
    assert.match(neutral, /border:\s*var\(--app-border-width\)\s*solid\s*var\(--color-border\)/);
    const provenance = rules(c360Css, '.customer360-chip--provenance');
    assert.match(provenance, /background:\s*var\(--color-provenance-soft\)/);
    assert.match(provenance, /color:\s*var\(--color-provenance\)/);
    assert.match(provenance, /border-color:\s*var\(--color-provenance-border\)/);
    const success = rules(c360Css, '.customer360-chip--success');
    assert.match(success, /background:\s*var\(--color-success-soft\)/);
    assert.match(success, /color:\s*var\(--color-success\)/);
    assert.match(success, /border-color:\s*var\(--color-success\)/);
    /* Tokens only: no literal colour anywhere in the chip family. */
    for (const css of [neutral, provenance, success]) assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'chips are built from tokens');
});

test('D-Calling-workspace-deskto-6: the Calling workspace no longer uses the legacy .pill classes', () => {
    const src = jsx(followUps);
    assert.doesNotMatch(src, /\bpill-soft\b/, 'the emerald .pill-soft is gone from this page');
    for (const legacy of ['pill-mid', 'pill-muted', 'pill-success', 'pill-danger', 'pill-light', 'pill-deep', 'pill-info']) {
        assert.doesNotMatch(src, new RegExp(`\\b${legacy}\\b`), `${legacy} is gone from this page`);
    }
    assert.doesNotMatch(src, /className="pill[ "]/, 'no bare .pill either');
    /* The global rule itself is untouched: other pages still read it. */
    const pillSoft = rules(globals, '.pill-soft');
    assert.match(pillSoft, /var\(--emerald\)|rgba\(17,\s*116,\s*95/, 'the global .pill-soft rule is left alone');
});

test('D-Calling-workspace-deskto-6: neutral for facts and states, success only for a reached call', () => {
    const src = jsx(followUps);
    /* The chip class constants, so a chip is never spelled by hand. */
    assert.match(src, /const CHIP\s*=\s*'customer360-chip'/);
    assert.match(src, /const CHIP_SUCCESS\s*=\s*'customer360-chip customer360-chip--success'/);
    assert.match(src, /const CHIP_PROVENANCE\s*=\s*'customer360-chip customer360-chip--provenance'/);
    /* Workflow, due, other-open, logged-by-hand, work type and task state. */
    assert.match(src, /<span className=\{CHIP\}>\{thankYou &&[\s\S]{0,140}workflowLabel\(task\.workflow\)\}<\/span>/, 'the panel workflow chip is neutral');
    assert.match(src, /<span className=\{CHIP\}>\{workflowLabel\(row\.workflow\)\}<\/span>/, 'the queue workflow chip is neutral');
    assert.match(src, /className=\{CHIP\} title=\{thankYou \?[\s\S]{0,200}Due \{stamp\(task\.due_at\)\}/, 'the due chip is neutral');
    assert.match(src, /<span className=\{CHIP\}>\{row\.other_active_tasks\} other open<\/span>/);
    assert.match(src, /<span className=\{CHIP\}>Logged by hand · no calling system connected<\/span>/);
    assert.match(src, /className=\{row\.source === 'scheme_callback' \? CHIP_PROVENANCE : CHIP\}/, "the work type is neutral, with the ice chip for Kitty");
    /* Task state and claim. */
    assert.match(src, /if \(!claim\) return <span className=\{CHIP\}>\{stateLabel\(task\.task_state\)\}<\/span>/);
    assert.match(src, /className=\{`\$\{CHIP\} customer360-claim`\}/);
    /* A remark is green only when the call reached the customer. */
    assert.match(src, /const remarkPillClass = \(reached\) => \(reached === true \? CHIP_SUCCESS : CHIP\)/);
    /* No answer, busy, switched off and wrong number are the unreached set, so
       remarkPillClass gives them the neutral chip. */
    assert.match(src, /const UNREACHED = new Set\(\['no_answer', 'busy', 'switched_off', 'wrong_number'\]\)/);
    assert.match(src, /followUpCallReached = \(call\) => \(call\.business_outcome \? !UNREACHED\.has\(call\.business_outcome\) : null\)/);
});

/* ── D-Calling-workspace-deskto-8: call panel header ──────────────────── */

test('D-Calling-workspace-deskto-8: the customer name is a 22px h2 and Open Customer 360 a 44px button', () => {
    const name = rules(c360Css, '.customer360-task__name');
    assert.match(name, /font-size:\s*var\(--fs-xl\)/, '--fs-xl tops out at 21.5px, the token nearest the canvas 22px');
    assert.match(name, /font-weight:\s*var\(--font-weight-heading\)/);
    const open = rules(c360Css, '.customer360-task__open.app-button');
    assert.match(open, /min-height:\s*var\(--control-height-md\)/, 'a 44px touch target at every width');
    assert.match(open, /text-decoration:\s*none/, 'a button, not an underlined link');
    const src = jsx(followUps);
    assert.match(src, /<h2 className="customer360-task__name">\{task\.customer_name \|\| 'Customer'\}<\/h2>/);
    assert.match(src, /<Link className="app-button app-button--secondary app-button--md customer360-task__open"/, 'the shared button classes on a react-router Link');
    assert.doesNotMatch(src, /<Link className="customer360-link" to=\{`\/crm\/customer/, 'no 16px text link any more');
});

test('D-Calling-workspace-deskto-8: the reason row reads workflow · source · due, with the reason folded in', () => {
    const src = jsx(followUps);
    const row = src.slice(src.indexOf('<ContactBadge task={task} />'), src.indexOf('{task.due_at &&'));
    assert.ok(row.indexOf('workflowLabel(task.workflow)') >= 0, 'the workflow chip is in the row');
    assert.ok(row.indexOf('sourceText(context?.source, task)') > row.indexOf('workflowLabel(task.workflow)'),
        'the bill or source text follows the workflow chip');
    assert.match(src, /sourceText\(context\?\.source, task\)\}\{task\.reason \? ` · \$\{task\.reason\}` : ''\}/,
        "the task's own reason is folded into the row, not dropped on a line of its own");
    assert.doesNotMatch(src, /\{task\.reason && <p className="customer360-remark"/, 'the separate reason paragraph is gone');
    /* A thank-you carries the canvas receipt mark. */
    assert.match(src, /IconReceipt/, 'IconReceipt is imported and used');
    assert.match(src, /\{thankYou && <span className="customer360-chip__icon" aria-hidden><IconReceipt size=\{12\} \/><\/span>\}/);
    /* Headings nest: the page h1, the panel name and "My queue" as h2, the
       three call steps as h3 (SectionCard's title is an h2 by default). */
    assert.match(src, /<h3 id=\{titleId\} className="customer360-step__title">/);
    assert.match(src, /<SectionCard title="My queue"/);
    assert.doesNotMatch(src, /<SectionCard title="My queue" headingLevel=/, 'the queue card keeps the default h2');
});

/* ── D-Calling-workspace-mobile-3: gold is for actions, not state ─────── */

test('D-Calling-workspace-mobile-3: selected options and tabs are ink, never gold', () => {
    const src = jsx(followUps);
    /* Every option and every tab is a secondary button. */
    const choice = src.slice(src.indexOf('function ChoiceGroup'), src.indexOf('function CallStep'));
    assert.match(choice, /variant="secondary" className="customer360-choice"/);
    assert.doesNotMatch(choice, /variant="primary"/, 'a checked option is not the page primary');
    const strip = src.slice(src.indexOf('function TabStrip'), src.indexOf('function ChoiceGroup'));
    assert.match(strip, /variant="secondary"/);
    assert.match(strip, /className="customer360-filled-tab"/);
    assert.doesNotMatch(strip, /variant="primary"/, 'a selected tab is not the page primary');
    /* The checked option: ink border plus an inset ink line, and a radio dot. */
    const checked = rules(c360Css, '.customer360-choice.app-button[aria-checked="true"],\n.customer360-choice.app-button[aria-checked="true"]:not(:disabled):hover');
    assert.match(checked, /border-color:\s*var\(--color-text\)/);
    assert.match(checked, /box-shadow:\s*inset 0 0 0 var\(--app-border-width\) var\(--color-text\)/);
    assert.match(checked, /color:\s*var\(--color-text\)/);
    const dot = rules(c360Css, '.customer360-choice.app-button::before');
    assert.match(dot, /border:\s*var\(--app-border-width\)\s*solid\s*var\(--color-border-strong\)/);
    assert.match(dot, /border-radius:\s*var\(--r-pill\)/);
    assert.match(rules(c360Css, '.customer360-choice.app-button[aria-checked="true"]::before'), /border:\s*var\(--space-1\)\s*solid\s*var\(--color-text\)/);
    /* The option keeps the 44px control height. */
    assert.match(rules(c360Css, '.customer360-choice.app-button'), /min-height:\s*var\(--control-height-md\)/);
    /* The selected tab is the canvas's filled segment, in ink. */
    const tab = rules(c360Css, '.customer360-filled-tab.app-button[aria-selected="true"],\n.customer360-filled-tab.app-button[aria-selected="true"]:not(:disabled):hover');
    assert.match(tab, /background:\s*var\(--color-text\)/);
    assert.match(tab, /border-color:\s*var\(--color-text\)/);
    /* Nothing in the page's chip, option or tab states reaches for the gold. */
    for (const css of [checked, dot, tab]) assert.doesNotMatch(css, /--color-accent|--gold/, 'gold stays for actions (OQ-18)');
});

/* ── D-Calling-workspace-mobile-6: the dial card's primary action ─────── */

test('D-Calling-workspace-mobile-6: Dial on phone is the dial card primary, on its own line', () => {
    const src = jsx(followUps);
    const card = src.slice(src.indexOf('function DialCard'), src.indexOf('const eligibleReady'));
    /* The number block first, the badge on the number row, then the button. */
    const number = card.indexOf('className="customer360-dial__number"');
    const badge = card.indexOf('<ContactBadge task={task} />');
    const button = card.indexOf('customer360-dial__action');
    assert.ok(number > 0 && badge > number, 'the do-not-contact badge stays on the number row');
    assert.ok(button > badge, 'the dial button comes after the number block');
    assert.match(card, /<AppButton size="lg" className="customer360-dial__action app-button--full-mobile"/, 'the gold primary at 48px, full width on a phone');
    assert.doesNotMatch(card, /variant="secondary"[^>]*Dial on phone|Dial on phone[\s\S]{0,40}variant="secondary"/, 'no longer a white secondary');
    assert.match(card, /onClick=\{dial\} disabled=\{!phone\}>Dial on phone/, 'still disabled with no number, a masked number or a restricted customer');
    assert.match(card, /const phone = masked \|\| restricted \? '' :/, 'masked and restricted both clear the number');
    /* The container is a class, not the inline BETWEEN row. */
    assert.match(card, /<div className="customer360-dial">/);
    assert.doesNotMatch(card, /style=\{DIAL\}/);
    assert.doesNotMatch(src, /const DIAL =/, 'the inline DIAL style object is gone');
    const dial = rules(c360Css, '.customer360-dial');
    assert.match(dial, /background:\s*var\(--surface-2\)/);
    assert.match(rules(c360Css, '.customer360-dial__action.app-button'), /min-height:\s*var\(--control-height-lg\)/, '48px');
    /* The column stacking lives under the phone breakpoint. */
    const phone = media(c360Css, '(max-width: 767px)');
    assert.match(phone, /\.customer360-dial__number\s*\{[^}]*flex-direction:\s*column/);
    assert.match(phone, /\.customer360-dial__action\.app-button\s*\{[^}]*justify-self:\s*stretch/);
    /* `align-items: stretch` on that column applies to BOTH children, and the
       second is ContactBadge — a 24px status pill, which must not be blown out
       to the card's width (D-Customer-360-profile-web-13). */
    assert.match(phone, /\.customer360-dial__number > \.customer360-chip\s*\{[^}]*align-self:\s*(?:start|flex-start)/,
        'the do-not-contact badge keeps its intrinsic width');
});

/* ── D-tokens-6: selected tabs, segments and option chips ─────────────── */

test('D-tokens-6: selected tabs, segments and option chips are ink, not gold', () => {
    /* Underline tabs: ink text on a 2px ink rule. */
    const tva = rules(targets, '.tva-tabs button:not(.app-button).is-active');
    assert.match(tva, /color:\s*var\(--color-text\)/);
    assert.match(tva, /background:\s*transparent/);
    assert.match(tva, /border-bottom-color:\s*var\(--color-text\)/);
    assert.match(rules(targets, '.tva-tabs button:not(.app-button)'), /border-bottom:\s*calc\(var\(--app-border-width\) \* 2\)\s*solid\s*transparent/,
        'the 2px rule is on the base tab, so the active tab only recolours it');
    /* Filled segments and queue toggles: ink fill, inverse label. The
       achievement view toggle is in this list with its own selector: it is a
       role=group marking the chosen view with aria-pressed, NOT the .tva-tabs
       tablist, so the shared rule above never reached it. CLEANUP-R3-G1
       correctly deleted the stale .is-on rule in TargetDashboard.css (nothing
       sets that class since U131) but that had been the only thing painting it,
       which left the chosen view plain white; CLEANUP-SWEEP re-added the recipe
       on the attribute TargetDashboard.jsx really sets. */
    const filled = [
        ['targets-pages.css', rules(targetsPages, '.tgx .tva-tabs .app-button[aria-selected="true"]')],
        ['targets-pages.css achievement', rules(targetsPages, '.tgx .tgx-tabs .app-button[aria-pressed="true"]')],
        ['advance-orders.css queue', rules(advanceOrders, '.aox-queue-tabs .app-button.is-active,\n.aox-queue-tabs .app-button.is-active:not(:disabled):hover')],
        ['advance-orders.css source', rules(advanceOrders, '.aox-source-toggle .app-button.is-active,\n.aox-source-toggle .app-button.is-active:not(:disabled):hover')],
    ];
    for (const [where, css] of filled) {
        assert.match(css, /background:\s*var\(--color-text\)/, `${where}: ink fill`);
        assert.match(css, /border-color:\s*var\(--color-text\)/, `${where}: ink border`);
        assert.match(css, /color:\s*var\(--color-text-inverse\)/, `${where}: inverse label`);
        assert.doesNotMatch(css, /--color-accent/, `${where}: no gold`);
    }
    /* On the ink-filled queue tab the count stays readable. */
    const count = rules(advanceOrders, '.aox-queue-tabs .is-active .aox-queue-count');
    assert.match(count, /background:\s*var\(--color-surface\)/);
    assert.match(count, /color:\s*var\(--color-text\)/, 'never currentColor, which would be the inverse label on a white badge');
    /* The option chip: white with a 2px ink border — and it keeps that look
       under the pointer. `.confirm-reason-chip:hover:not(:disabled)` is 0,3,0
       and repaints the surface to --color-surface-inset, so the selected chip
       needs its own hover twin at the same specificity or the chosen reason
       loses the canvas .opt.on look the moment it is hovered. */
    const chip = rules(globals, '.confirm-reason-chip.is-active,\n.confirm-reason-chip.is-active:hover:not(:disabled)');
    assert.equal(allRules(globals, '.confirm-reason-chip.is-active').length, 0,
        'the .is-active rule carries its hover twin, never stands alone');
    assert.match(chip, /background:\s*var\(--color-surface\)/);
    assert.match(chip, /border-color:\s*var\(--color-text\)/);
    assert.match(chip, /box-shadow:\s*inset 0 0 0 var\(--app-border-width\) var\(--color-text\)/);
    assert.match(chip, /color:\s*var\(--color-text\)/);
    assert.doesNotMatch(chip, /--color-accent/);
    /* Customer 360's own underline tab was already ink; it stays that way. */
    const c360Tab = rules(c360Css, '.customer360-tab.app-button[aria-selected="true"],\n.customer360-tab.app-button[aria-selected="true"]:not(:disabled):hover');
    assert.match(c360Tab, /border-bottom-color:\s*var\(--color-text\)/);
    assert.doesNotMatch(c360Tab, /--color-accent|--gold/);
});

/* ── D-Customer-360-profile-web-15: 390px section headers ─────────────── */

test('D-Customer-360-profile-web-15: a card sub drops under a single-line title at 390px', () => {
    const phone = media(c360Css, '(max-width: 767px)');
    assert.match(phone, /\.customer360-page \.sov-card__toggle\s*\{[^}]*flex-wrap:\s*wrap/);
    const sub = /\.customer360-page \.sov-card__sub\s*\{([^}]*)\}/.exec(phone);
    assert.ok(sub, '.customer360-page .sov-card__sub is set on phones');
    assert.match(sub[1], /flex-basis:\s*100%/, 'the sub takes a line of its own');
    assert.match(sub[1], /padding-inline-start:\s*var\(--space-6\)/, 'and lines up under the title, past the chevron');
});

/* ── D-Calling-workspace-mobile-12: provenance / partial data ─────────── */

test('D-Calling-workspace-mobile-12: a coverage notice wears the provenance ice', () => {
    const note = rules(c360Css, '.customer360-note--provenance');
    assert.match(note, /background:\s*var\(--color-provenance-soft\)/);
    assert.match(note, /border:\s*var\(--app-border-width\)\s*solid\s*var\(--color-provenance-border\)/);
    assert.match(note, /border-radius:\s*var\(--radius-md\)/);
    assert.match(note, /color:\s*var\(--text\)/);
    const src = jsx(followUps);
    assert.match(src, /className="customer360-note customer360-note--provenance" role="status">\{PART_LABELS\[part\]\} are unavailable right now\. Other remarks are shown\./,
        'the missing-part note is a provenance notice and keeps role="status"');
    assert.match(src, /className="customer360-note customer360-note--provenance" role="status">No other remarks are recorded\./,
        'and so is the fallback shown when some parts are missing');
});

/* ── D-Calling-workspace-mobile-14: date field consistency ────────────── */

test('D-Calling-workspace-mobile-14: date and time fields share one label style', () => {
    /* Both base `.date-field span` generations now carry the shared label
       tokens, not the tiny uppercase ones. */
    const spans = allRules(globals, '.date-field span');
    assert.equal(spans.length, 2, 'the two base generations are both reached');
    for (const css of spans) {
        assert.match(css, /font-size:\s*var\(--fs-label\)/);
        assert.match(css, /letter-spacing:\s*0\b/);
        assert.match(css, /text-transform:\s*none/);
        assert.doesNotMatch(css, /text-transform:\s*uppercase/);
        assert.doesNotMatch(css, /font-size:\s*10px/);
        assert.doesNotMatch(css, /var\(--font-condensed\)/);
    }
    /* The phone label pins no longer shrink it to 10px / 9.5px uppercase. */
    assert.doesNotMatch(code(globals), /^\s*\.date-field span,\s*$/m, 'no phone pin lists .date-field span any more');
    /* The shared override agrees with the base now (its !important flags stay
       as the guard D-Calling-workspace-deskto-10 put there). */
    const label = rules(globals, '.date-display-field > .date-display-field__label');
    assert.match(label, /font-size:\s*var\(--fs-label\)/);
    assert.match(label, /text-transform:\s*none/);
    /* One shared date control, one surface. The Calling workspace /
       Customer 360 white exception is gone: the owner settled it on 20-Sep,
       'the shared date control is platinum, not white'
       (docs/implementation/OWNER_DECISIONS_2026-09-14.md:164). */
    const wrap = rules(globals, '.date-display-field > .date-display-input-wrap');
    assert.match(wrap, /height:\s*var\(--control-height-md\)/);
    assert.doesNotMatch(wrap, /background/, 'the shared child rule repaints nothing app-wide');
    assert.doesNotMatch(code(globals), /\.customer360-page \.date-display-field > \.date-display-input-wrap/,
        'no white scope survives the owner answer');
    const base = rules(globals, '.date-display-input-wrap,\n.sales-date-input-wrap');
    assert.match(base, /border:\s*var\(--app-border-width\)\s*solid\s*var\(--color-border\)/);
    assert.match(base, /background:\s*var\(--color-surface-muted\)/, 'D-tokens-3 owns the control on every route');
    /* The icon sits inside the field, and an empty value reads as a muted
       placeholder, never "-". */
    const field = jsx(dateField);
    const wrapAt = field.indexOf('className="date-display-input-wrap"');
    assert.ok(wrapAt > 0);
    assert.ok(field.indexOf('<IconCalendar') > wrapAt, 'IconCalendar is inside the field, not in the label');
    assert.match(field, /className="date-display-input-wrap__icon"/);
    assert.match(field, /DATE_PLACEHOLDER_FORM = 'Choose a date'/);
    assert.match(field, /const shown = hasValue \? prettyDate\(value\) : emptyText/);
    assert.doesNotMatch(field, /:\s*'-'/, 'never a bare dash for an empty date');
    assert.match(rules(globals, '.date-display-input-wrap .date-display-value.is-placeholder'), /color:\s*var\(--color-text-muted\)/);
});

/* ── D-Calling-workspace-deskto-14: the page keeps its name ───────────── */

test('D-Calling-workspace-deskto-14: the owner kept "Customer Follow-ups" (19-Sep)', () => {
    assert.match(jsx(sidebar), /to: '\/crm\/follow-ups',\s*label: 'Customer Follow-ups'/, 'the sidebar item is unchanged');
    assert.match(jsx(followUps), /usePageHeaderSet\(\{ label: 'CRM', title: 'Customer Follow-ups'/, 'the topbar title is unchanged');
    assert.doesNotMatch(jsx(sidebar) + jsx(followUps), /Calling workspace/, 'the canvas name was not adopted');
});

/* ── D-tokens-15 (part): monospace stacks and the Oswald pin ──────────── */

test('D-tokens-15: no stylesheet declares a monospace stack, and the Oswald pin is narrow', () => {
    for (const [name, css] of [['globals.css', globals], ['shell.css', shell], ['targets.css', targets],
        ['targets-pages.css', targetsPages], ['TargetDashboard.css', targetDashboard], ['advance-orders.css', advanceOrders],
        ['Customer360.css', c360Css]]) {
        assert.doesNotMatch(code(css), /SF Mono|Menlo|Consolas|monospace/i, `${name} declares no monospace stack`);
    }
    /* The pin covers form controls and code elements only: no element that
       merely holds text, so a cascade change cannot bring a legacy stack back
       through it. */
    const pin = /:where\(([^)]*)\)\s*\{([^}]*)\}/.exec(code(shell));
    assert.ok(pin, 'shell.css keeps the :where() Oswald pin');
    const targetsOfPin = pin[1].split(',').map((s) => s.trim()).sort();
    assert.deepEqual(targetsOfPin, ['button', 'code', 'input', 'kbd', 'optgroup', 'pre', 'samp', 'select', 'textarea'].sort());
    assert.match(pin[2], /font-family:\s*var\(--font\) !important/);
});

/* ── D-tokens-15: the superseded dark-sidebar generation paints nothing ──
 * The generation that used to lay a dark surface, gold hairlines and a gold
 * active pill over the sidebar keeps its geometry only. Every colour it
 * declared is re-declared later — by the cream sidebar generation further down
 * globals.css and then by shell.css, which paints .sb from Pearl tokens — so
 * the literals were dead weight that any cascade change would have exposed. */

test('D-tokens-15: the dark-sidebar generation in globals.css declares no paint', () => {
    const start = globals.indexOf('/* Width only.');
    assert.ok(start > 0, 'the generation is still marked in globals.css');
    const end = globals.indexOf('\n.page {', start);
    assert.ok(end > start, 'the generation ends before the .page rule');
    const generation = code(globals.slice(start, end));
    /* The slice really is the whole generation, head to scrim. */
    for (const selector of ['.sb {', '.sb-head {', '.sb-nav {', '.sb-children {', '.sb-foot {',
        '.sb-user {', '.sb-user-name {', '.sb-user-role {', '.sb-scrim {']) {
        assert.ok(generation.includes(selector), `the slice covers ${selector}`);
    }
    assert.doesNotMatch(generation, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour literal is left');
    assert.doesNotMatch(generation, /(?:^|[\s;{])(?:color|background|box-shadow|border(?!-radius))[a-z-]*\s*:/mi,
        'geometry only: nothing in this generation paints any more');
    /* The rules whose only content was dark paint are gone outright. */
    for (const gone of ['.sb-brand .brand-rule', '.sb-close:hover', '.sb-link svg']) {
        assert.ok(!generation.includes(gone), `${gone} is no longer re-declared here`);
    }
    /* What replaced them: shell.css, from tokens. */
    assert.match(rules(shell, '.sb'), /background:\s*var\(--glass-fill-strong\)/);
    /* D-tokens-18: a gold hairline rule is --color-accent-hover, not bare accent. */
    assert.match(rules(shell, '.sb-brand .brand-rule'), /background:\s*var\(--color-accent-hover\)/);
    assert.match(rules(shell, '.sb-user-name'), /color:\s*var\(--color-text\)/);
    assert.match(rules(shell, '.sb-user-role'), /color:\s*var\(--color-text-muted\)/);
    assert.match(code(shell), /\.sb svg \{ color: currentColor !important; \}/);
});

/* ── D-tokens-15: the cream table and pager generations hold no palette ──
 * .data-table, .table-wrap, .pager and .pg-btn are dead class names: tables
 * render AppDataTable (.app-data-table__table) and pagination renders
 * AppPagination (.app-pagination). Their cream generations kept a full
 * pre-Pearl palette that only a cascade accident could have shown. */

/** Selector lists whose every selector needs one of the dead legacy classes. */
const DEAD_LEGACY = /\.(?:data-table|table-wrap|pg-btn|pager(?:-[a-z-]+)?)(?![a-zA-Z0-9_-])/;
const deadLegacyRules = (css) => {
    const body = code(css);
    const found = [];
    const stack = [];
    let preludeStart = 0;
    for (let i = 0; i < body.length; i += 1) {
        if (body[i] === '{') {
            stack.push({ prelude: body.slice(preludeStart, i), bodyStart: i + 1, nested: false });
            if (stack.length > 1) stack[stack.length - 2].nested = true;
            preludeStart = i + 1;
        } else if (body[i] === '}') {
            const block = stack.pop();
            if (block && !block.nested) {
                const parts = block.prelude.split(',').map((s) => s.trim()).filter(Boolean);
                const dead = parts.length > 0 && !parts[0].startsWith('@')
                    && parts.every((s) => !/:is\(|:where\(|:has\(/.test(s) && DEAD_LEGACY.test(s.replace(/:not\([^)]*\)/g, '')));
                if (dead) found.push({ selector: parts.join(', '), body: body.slice(block.bodyStart, i) });
            }
            preludeStart = i + 1;
        }
    }
    return found;
};

test('D-tokens-15: no dead legacy table or pager rule declares a colour', () => {
    const found = deadLegacyRules(globals);
    assert.ok(found.length > 10, 'the legacy generations are still there to check');
    const painted = [];
    for (const rule of found) {
        for (const declaration of rule.body.split(';')) {
            if (!declaration.trim()) continue;
            /* A colour that arrives through var() is a token, and stays. */
            const bare = declaration.replace(/var\([^)]*\)/g, '');
            if (/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(bare)) painted.push(`${rule.selector} { ${declaration.trim()} }`);
        }
    }
    assert.deepEqual(painted, [], 'every literal colour is gone from the dead table and pager rules');
});

test('D-tokens-15: nothing renders the legacy .data-table / .table-wrap skin', () => {
    /* The premise of the deletion above: nothing renders those class names.
       AsyncTableRegion was the last holder; DESIGN-R3-G2-FU8 repointed its two
       defaults at the Pearl skin, so even a future caller cannot resurrect the
       stripped cream generation. A new table should still be an AppDataTable. */
    const asyncRegion = read('src/components/ui/AsyncTableRegion.jsx');
    assert.match(asyncRegion, /tableClassName = 'app-data-table__table'/, 'its table default is the Pearl skin');
    assert.match(asyncRegion, /const wrapClass = \[\s*'app-data-table',/, 'and so is its wrapper default');
    assert.doesNotMatch(asyncRegion.replace(/\/\*[\s\S]*?\*\//g, ''), /'(?:table-wrap|data-table)'/,
        'AsyncTableRegion names neither legacy class outside its comments');
    const srcDir = new URL('../src/', import.meta.url);
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (
        entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]
    ));
    const files = walk(srcDir).filter((url) => /\.(jsx|js)$/.test(url.pathname));
    const importers = files.filter((url) => !url.pathname.endsWith('/AsyncTableRegion.jsx')
        && /from\s+['"][^'"]*AsyncTableRegion\.jsx['"]/.test(fs.readFileSync(url, 'utf8')));
    assert.deepEqual(importers.map((url) => url.pathname.split('/src/')[1]), [],
        'no module imports AsyncTableRegion, so .table-wrap / .data-table never render');
    /* The route-level skeleton wears the Pearl table skin, not the legacy one. */
    const skeleton = read('src/components/ui/TableSkeleton.jsx');
    assert.match(skeleton, /className = 'app-data-table__table'/);
    /* And the pager classes exist nowhere but the stylesheet. */
    const rendered = files.map((url) => fs.readFileSync(url, 'utf8')).join('\n');
    assert.doesNotMatch(rendered, /className=(?:"|'|\{`)[^"'`]*\bpg-btn\b/, 'nothing renders .pg-btn');
    assert.doesNotMatch(rendered, /className=(?:"|'|\{`)[^"'`]*\bpager(?:-[a-z-]+)?\b/, 'nothing renders .pager');
});

/* ── D-tokens-15: the first pill generation is ink only ─────────────────── */

test('D-tokens-15: the first .pill-* generation declares no surface or border', () => {
    const start = globals.indexOf('/* The first pill generation keeps its ink only');
    assert.ok(start > 0, 'the generation is marked in globals.css');
    const generation = globals.slice(start, globals.indexOf('\n.pill-danger', start));
    const lines = code(generation).split('\n').map((line) => line.trim()).filter(Boolean);
    assert.deepEqual(lines, [
        '.pill-deep    { color: var(--text-inv); }',
        '.pill-mid     { color: var(--text); }',
        '.pill-soft    { color: var(--text-soft); }',
        '.pill-light   { color: var(--text-muted); }',
        '.pill-muted   { color: var(--text-muted); }',
    ], 'each first-generation pill keeps its ink and nothing else');
    /* The second generation, which supersedes them, is still the one painting. */
    for (const tone of ['deep', 'mid', 'soft', 'light', 'muted']) {
        const later = allRules(globals, `.pill-${tone}`).slice(1);
        assert.ok(later.length >= 1, `.pill-${tone} still has a later generation`);
        assert.match(later.join('\n'), /background/, `.pill-${tone} is painted by the later generation`);
    }
    /* .pill-danger and .pill-info have no later generation, so their literals
       stay until the owner picks a token for them (recorded as a follow-up). */
    assert.equal(allRules(globals, '.pill-danger').length, 1);
    assert.equal(allRules(globals, '.pill-info').length, 1);
});

/* ── D-tokens-15: SearchableSelect keeps no literal shell.css re-declares ─ */

/** Leaf rules of a stylesheet, with the at-rule depth they sit at. */
const leafRules = (css) => {
    const body = code(css);
    const out = [];
    const stack = [];
    let preludeStart = 0;
    for (let i = 0; i < body.length; i += 1) {
        if (body[i] === '{') {
            stack.push({ preludeStart, bodyStart: i + 1, nested: false, depth: stack.length });
            if (stack.length > 1) stack[stack.length - 2].nested = true;
            preludeStart = i + 1;
        } else if (body[i] === '}') {
            const block = stack.pop();
            if (block && !block.nested) {
                out.push({
                    depth: block.depth,
                    selectors: body.slice(block.preludeStart, block.bodyStart - 1).trim().replace(/\s+/g, ' '),
                    body: body.slice(block.bodyStart, i),
                });
            }
            preludeStart = i + 1;
        }
    }
    return out;
};
const propertyOf = (declaration) => (/^\s*([a-z-]+)\s*:/.exec(declaration) || [])[1];

test('D-tokens-15: no .ss-* literal survives that shell.css already re-declares', () => {
    /* shell.css loads after globals.css, so its top-level rule wins over an
       equal selector. Any literal left under such a selector is dead paint. */
    const shellCover = new Map();
    for (const rule of leafRules(shell)) {
        if (rule.depth > 0) continue;
        for (const declaration of rule.body.split(';')) {
            const property = propertyOf(declaration);
            if (!property) continue;
            for (const selector of rule.selectors.split(',').map((s) => s.trim()).filter(Boolean)) {
                if (!shellCover.has(selector)) shellCover.set(selector, new Set());
                shellCover.get(selector).add(property);
            }
        }
    }
    assert.ok(shellCover.has('.ss-trigger') && shellCover.has('.ss-panel'), 'shell.css owns the select skin');
    const dead = [];
    for (const rule of leafRules(globals)) {
        const selectors = rule.selectors.split(',').map((s) => s.trim()).filter(Boolean);
        if (!selectors.length || selectors[0].startsWith('@')) continue;
        if (!selectors.every((s) => /(?:^|[\s>+~])\.ss(?:[-.:\s]|$)/.test(s))) continue;
        for (const declaration of rule.body.split(';')) {
            if (!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(declaration.replace(/var\([^)]*\)/g, ''))) continue;
            const property = propertyOf(declaration);
            if (!property) continue;
            const covered = selectors.every((selector) => {
                const properties = shellCover.get(selector);
                return properties && [...properties].some((declared) => declared === property || property.startsWith(`${declared}-`));
            });
            if (covered) dead.push(`${rule.selectors} { ${declaration.trim()} }`);
        }
    }
    assert.deepEqual(dead, [], 'every .ss-* literal that shell.css overrides is gone');
});
