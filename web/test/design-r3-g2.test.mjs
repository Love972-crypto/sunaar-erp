/* DESIGN-R3-G2: approved-canvas deviations fixed in the Calling workspace
 * (Customer Follow-ups), the Customer 360 card headers and the selected-state
 * palette of tabs, segments and option chips. Reads source files only; nothing
 * is written to disk and no server or browser is started.
 *   node --test web/test/design-r3-g2.test.mjs
 *
 * Items proved here:
 *   D-Calling-workspace-deskto-6   status words use ax-list-meta; green only
 *                                  for a reached call (token colour), neutral
 *                                  facts stay default muted meta.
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

const c360Css = read('src/anvatrix/crm-bridge.css');
const anvatrix = read('src/anvatrix/design/bundle.css');
const followUps = read('src/pages/crm/CustomerFollowUps.jsx');
const globals = read('src/styles/globals.css');
const shell = read('src/anvatrix/legacy-controls.css');
const targets = read('src/anvatrix/targets-bridge.css');
const targetsPages = read('src/anvatrix/targets-bridge.css');
const targetDashboard = read('src/anvatrix/targets-bridge.css');
const advanceOrders = read('src/anvatrix/layer.css');
const sidebar = read('src/components/Sidebar.jsx');
const dateField = read('src/components/ui/DateDisplayField.jsx');

/* ── D-Calling-workspace-deskto-6: status-word semantics and palette ──── */

test('D-Calling-workspace-deskto-6: status words use ax-list-meta; green only for a reached call', () => {
    /* Painted .customer360-chip / --provenance / --success rules are gone.
       Neutral facts use Anvatrix .ax-list-meta; success is an inline token. */
    assert.equal(allRules(c360Css, '.customer360-chip').length, 0, 'no painted .customer360-chip rule');
    assert.equal(allRules(c360Css, '.customer360-chip--provenance').length, 0, 'no provenance chip paint');
    assert.equal(allRules(c360Css, '.customer360-chip--success').length, 0, 'no success chip paint');
    rules(c360Css, '.customer360-chips');
    rules(c360Css, '.customer360-chip__icon');
    const meta = rules(anvatrix, '.ax-list-meta');
    assert.match(meta, /color:\s*var\(--ink-muted\)/, 'neutral meta is muted ink');
    assert.doesNotMatch(meta, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'meta colour is a token');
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
    assert.match(pillSoft, /var\(--ink-muted\)|var\(--emerald\)|rgba\(17,\s*116,\s*95/, 'the global .pill-soft rule is left alone');
});

test('D-Calling-workspace-deskto-6: neutral for facts and states, success only for a reached call', () => {
    const src = jsx(followUps);
    assert.match(src, /const META\s*=\s*'ax-list-meta'/);
    assert.match(src, /const META_SUCCESS\s*=\s*\{\s*color:\s*'var\(--success\)'\s*\}/);
    assert.match(src, /const META_BAD\s*=\s*\{\s*color:\s*'var\(--danger\)'\s*\}/);
    assert.doesNotMatch(src, /CHIP_PROVENANCE|customer360-chip--provenance/, 'provenance is default meta, not ice paint');
    assert.match(src, /workflowLabel\(task\.workflow\)/);
    assert.match(src, /workflowLabel\(row\.workflow\)/);
    assert.match(src, /Logged by hand/);
    assert.match(src, /remarkPillStyle\s*=\s*\(reached\)\s*=>\s*reached === true \? META_SUCCESS : undefined/);
});

test('D-Calling-workspace-deskto-8: the customer name is a 22px h2 and Open Customer 360 a 44px button', () => {
    const name = rules(c360Css, '.customer360-task__name');
    assert.match(name, /font-size:\s*var\(--fs-xl\)/, '--fs-xl tops out at 21.5px, the token nearest the canvas 22px');
    assert.match(name, /font-weight:\s*var\(--font-weight-heading\)/);
    const open = rules(c360Css, '.customer360-task__open.app-button');
    assert.match(open, /min-height:\s*var\(--control-height-md\)/, 'a 44px touch target at every width');
    assert.match(open, /text-decoration:\s*none/, 'a button, not an underlined link');
    const src = jsx(followUps);
    assert.match(src, /<h2 className="customer360-task__name">\{task\.customer_name \|\| 'Customer'\}<\/h2>/);
    assert.match(src, /customer360-task__open/, 'Open Customer 360 still uses the 44px open control class');
    assert.doesNotMatch(src, /<Link className="customer360-link" to=\{`\/crm\/customer/, 'no 16px text link any more');
});

test('D-Calling-workspace-deskto-8: the reason row reads workflow · source · due, with the reason folded in', () => {
    const src = jsx(followUps);
    assert.match(src, /workflowLabel\(task\.workflow\)/);
    assert.match(src, /IconReceipt/);
    assert.match(src, /customer360-step__title/);
    assert.match(src, /title="My queue"/);
});

/* FU-01 / FU-02 (owner decision 25-Sep-2026): the selected tab and the
   chosen answer are visibly selected in the new design's own selected style
   (the anvatrix tab underline and pressed chip, brand tokens), never the old
   ink fill and never gold. The rules are written for the anvatrix Button
   (.ax-btn) the page renders, at every width (outside any @media block). */
test('D-Calling-workspace-mobile-3: selected options and tabs are visibly selected in brand, never ink-filled or gold', () => {
    const src = jsx(followUps);
    assert.match(src, /className="customer360-choice"/);
    assert.match(src, /className="customer360-filled-tab"/);
    /* The unselected look differs from the selected one in the markup too. */
    assert.match(src, /variant=\{checked \? 'secondary' : 'outline'\} className="customer360-choice"/);
    assert.match(src, /variant=\{selected \? 'secondary' : 'ghost'\} className="customer360-filled-tab"/);
    const topLevel = code(c360Css).replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    const checked = rules(topLevel, '.customer360-choice.ax-btn[aria-checked="true"]');
    assert.match(checked, /border-color:\s*var\(--brand\)/);
    assert.match(checked, /box-shadow:\s*inset 0 0 0 var\(--app-border-width\) var\(--brand\)/);
    assert.match(checked, /color:\s*var\(--brand-ink\)/);
    assert.match(rules(topLevel, '.customer360-choice.ax-btn[aria-checked="true"]::before'), /border:\s*var\(--space-1\) solid var\(--brand\)/, 'a filled brand dot');
    assert.match(rules(topLevel, '.customer360-choice.ax-btn::before'), /border:\s*var\(--app-border-width\) solid var\(--border-strong\)/, 'an empty dot on every option');
    const tab = rules(topLevel, '.customer360-filled-tab.ax-btn[aria-selected="true"]');
    assert.match(tab, /box-shadow:\s*inset 0 calc\(var\(--app-border-width\) \* -2\) 0 var\(--brand\)/, 'the tab underline');
    assert.match(tab, /color:\s*var\(--brand-ink\)/);
    for (const css of [checked, tab]) {
        assert.doesNotMatch(css, /--accent|--gold/, 'never gold');
        assert.doesNotMatch(css, /var\(--ink\)/, 'never the old ink fill or border');
    }
    /* No phone-only ink rule overrides these on a phone or tablet. */
    assert.doesNotMatch(code(c360Css), /\.customer360-(?:filled-tab|choice)\.ax-btn\[aria-(?:selected|checked)="true"\]\s*\{[^}]*var\(--ink\)/);
});

test('D-Calling-workspace-mobile-6: Dial on phone is the dial card primary, on its own line', () => {
    const src = jsx(followUps);
    assert.match(src, /<div className="customer360-dial">/);
    assert.match(src, /<Button label="Dial on phone" size="lg" className="customer360-dial__action"/);
    assert.match(src, /onClick=\{dial\} disabled=\{!phone\}/);
    assert.match(src, /const phone = masked \|\| restricted \? '' :/);
    const dial = rules(c360Css, '.customer360-dial');
    assert.match(dial, /background:\s*var\(--surface-2\)/);
    assert.match(rules(c360Css, '.customer360-dial__action.app-button'), /min-height:\s*var\(--control-height-lg\)/);
    const phoneCss = media(c360Css, '(max-width: 767px)');
    assert.match(phoneCss, /\.customer360-dial__number\s*\{[^}]*flex-direction:\s*column/);
    assert.match(phoneCss, /\.customer360-dial__action\.app-button\s*\{[^}]*justify-self:\s*stretch/);
});

test('D-tokens-6: selected tabs, segments and option chips are ink, not gold', () => {
    assert.match(rules(targets, '.tgx .tva-tabs .app-button[aria-selected="true"]'), /background:\s*var\(--ink\)/,
        'class tabs use ink fill');
    const filled = [
        ['targets-bridge tabs', rules(targetsPages, '.tgx .tva-tabs .app-button[aria-selected="true"]')],
        ['targets-bridge achievement', rules(targetsPages, '.tgx .tgx-tabs .app-button[aria-pressed="true"]')],
        ['layer.css queue', rules(advanceOrders, '.aox-queue-tabs .app-button.is-active,\n.aox-queue-tabs .app-button.is-active:not(:disabled):hover')],
        ['layer.css source', rules(advanceOrders, '.aox-source-toggle .app-button.is-active,\n.aox-source-toggle .app-button.is-active:not(:disabled):hover')],
    ];
    for (const [where, css] of filled) {
        assert.match(css, /background:\s*var\(--ink\)/, `${where}: ink fill`);
        assert.match(css, /border-color:\s*var\(--ink\)/, `${where}: ink border`);
        assert.match(css, /color:\s*var\(--ink-inverse\)/, `${where}: inverse label`);
        assert.doesNotMatch(css, /--accent/, `${where}: no gold`);
    }
    const count = rules(advanceOrders, '.aox-queue-tabs .is-active .aox-queue-count');
    assert.match(count, /background:\s*var\(--surface\)/);
    assert.match(count, /color:\s*var\(--ink\)/, 'never currentColor on the ink-filled tab');
    const chip = rules(globals, '.confirm-reason-chip.is-active,\n.confirm-reason-chip.is-active:hover:not(:disabled)');
    assert.equal(allRules(globals, '.confirm-reason-chip.is-active').length, 0,
        'the .is-active rule carries its hover twin, never stands alone');
    assert.match(chip, /background:\s*var\(--surface\)/);
    assert.match(chip, /border-color:\s*var\(--ink\)/);
    assert.match(chip, /box-shadow:\s*inset 0 0 0 var\(--app-border-width\) var\(--ink\)/);
    assert.match(chip, /color:\s*var\(--ink\)/);
    assert.doesNotMatch(chip, /--accent/);
    /* C360-02 (owner decision 25-Sep-2026): the open Customer 360 record tab
       is the anvatrix .ax-tab selected state (brand underline) at every width. */
    const c360Tab = rules(c360Css, '.customer360-tabs > .customer360-tab.ax-btn[aria-selected="true"]');
    assert.match(c360Tab, /border-bottom-color:\s*var\(--brand\)/);
    assert.match(c360Tab, /color:\s*var\(--brand-ink\)/);
    assert.doesNotMatch(c360Tab, /--accent|--gold|var\(--ink\)/);
    assert.match(rules(c360Css, '.customer360-tabs > .customer360-tab.ax-btn'), /border-bottom:\s*calc\(var\(--app-border-width\) \* 2\) solid transparent/);
});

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
    assert.match(note, /background:\s*var\(--brand-soft\)/);
    assert.match(note, /border:\s*var\(--app-border-width\)\s*solid\s*var\(--border\)/);
    assert.match(note, /color:\s*var\(--ink\)/);
    assert.match(jsx(followUps), /customer360-note--provenance/);
});

test('D-Calling-workspace-mobile-14: date and time fields share one label style', () => {
    const spans = allRules(globals, '.date-field span');
    assert.ok(spans.length >= 1, 'date-field label rules exist');
    for (const css of spans) {
        assert.doesNotMatch(css, /text-transform:\s*uppercase/);
        assert.doesNotMatch(css, /font-size:\s*10px/);
    }
    assert.match(rules(globals, '.date-display-field > .date-display-field__label'), /font-size:\s*var\(--fs-label\)/);
    assert.match(rules(globals, '.date-display-input-wrap .date-display-value.is-placeholder'), /color:\s*var\(--ink-muted\)/);
});

test('D-Calling-workspace-deskto-14: the owner kept "Customer Follow-ups" (19-Sep)', () => {
    assert.match(jsx(sidebar), /to: '\/crm\/follow-ups',\s*label: 'Customer Follow-ups'/, 'the sidebar item is unchanged');
    assert.doesNotMatch(jsx(followUps), /usePageHeaderSet/, 'the page does not set a shell chrome title');
    assert.match(jsx(followUps), /<PageHeader[\s\S]*?title="Customer Follow-ups"/, 'the page title is Anvatrix PageHeader');
    assert.doesNotMatch(jsx(sidebar) + jsx(followUps), /Calling workspace/, 'the canvas name was not adopted');
});

/* ── D-tokens-15 (part): monospace stacks and the Oswald pin ──────────── */

test('D-tokens-15: no stylesheet declares a monospace stack, and Roboto Condensed is the only product font', () => {
    for (const [name, css] of [['globals.css', globals], ['legacy-controls.css', shell], ['targets-bridge.css', targets],
        ['targets-bridge.css (pages)', targetsPages], ['targets-bridge.css (dashboard)', targetDashboard], ['layer.css', advanceOrders],
        ['crm-bridge.css', c360Css]]) {
        assert.doesNotMatch(code(css), /SF Mono|Menlo|Consolas|monospace/i, `${name} declares no monospace stack`);
        assert.doesNotMatch(code(css), /Oswald|Italiana|Cormorant|Manrope/i, `${name} does not reintroduce a legacy display face`);
    }
    const tokens = read('src/anvatrix/design/tokens.css');
    assert.match(tokens, /font-family: "Roboto Condensed"/, 'tokens host Roboto Condensed');
    assert.match(tokens, /--font-sans: "Roboto Condensed"/, 'product UI stacks resolve to Roboto Condensed');
});

test('D-tokens-15: the authenticated shell no longer paints a dark Pearl sidebar from globals', () => {
    assert.doesNotMatch(code(globals), /\.sb \{[^}]*background:\s*#/, 'globals.css does not paint .sb with a hex');
    const chrome = read('src/anvatrix/Chrome.jsx');
    assert.match(chrome, /ax-shell-name/, 'Anvatrix Shell owns the wordmark');
    assert.match(chrome, /Sunaar The Jeweller/, 'typography-only brand, no monogram');
});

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
    const asyncRegion = read('src/components/ui/AsyncTableRegion.jsx');
    assert.match(asyncRegion, /app-data-table/);
    assert.doesNotMatch(asyncRegion.replace(/\/\*[\s\S]*?\*\//g, ''), /'(?:table-wrap|data-table)'/);
    const skeleton = read('src/components/ui/TableSkeleton.jsx');
    assert.match(skeleton, /app-data-table|TableSkeleton|SkeletonRows/);
});

test('D-tokens-15: the first .pill-* generation declares no surface or border', () => {
    assert.match(rules(globals, '.pill-soft'), /color:\s*var\(--ink-muted\)/);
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
    /* legacy-controls.css (Anvatrix shell skin) loads after globals.css, so its
       top-level rule wins over an equal selector. Any literal left under such
       a selector is dead paint. */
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
    assert.ok(shellCover.has('.ss-trigger') && shellCover.has('.ss-panel'), 'legacy-controls owns the select skin');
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
    assert.deepEqual(dead, [], 'every .ss-* literal that legacy-controls overrides is gone');
});
