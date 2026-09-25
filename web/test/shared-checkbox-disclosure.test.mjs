/* U107 + U095 — the shared AppCheckbox and DisclosureButton.
 *
 * Both components are bundled in memory with the repo's esbuild (CSS as
 * empty, React bundled in) and rendered on the server, like
 * section-card-controlled.test.mjs. Nothing is written to disk and no
 * browser or Vite server starts. Handlers and refs are read from the element
 * tree a probe renders, so hooks run inside a real render. Covers:
 *   - AppCheckbox: the label.app-checkbox root, the inline variant (input
 *     only, still .app-checkbox), aria-label and extra props on the input,
 *     onChange(checked, event), disabled, className on the root, and
 *     indeterminate applied through the ref while the forwarded ref still
 *     receives the node;
 *   - DisclosureButton: type=button that cannot be overridden, the
 *     app-disclosure class merged with the page class, aria-expanded only
 *     when expanded is given, aria-controls, disabled, children rendered
 *     directly, and onClick passed through;
 *   - both are exported from the shared index, and shared.css styles them
 *     with theme tokens only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const { buildSync } = createRequire(import.meta.url)('esbuild');

const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppCheckbox } from './src/components/shared/AppCheckbox.jsx';
import { DisclosureButton } from './src/components/shared/DisclosureButton.jsx';
export const renderCheckbox = (props) => renderToStaticMarkup(createElement(AppCheckbox, props));
export const renderDisclosure = (props, ...children) => renderToStaticMarkup(createElement(DisclosureButton, props, ...children));
/* Render the component's own render function inside a probe so its hooks
   run, and hand back the element tree it returned. */
const probe = (component, props, ref = null) => {
    let tree = null;
    const Probe = () => { tree = component.render(props, ref); return tree; };
    renderToStaticMarkup(createElement(Probe));
    return tree;
};
export const checkboxTree = (props, ref) => probe(AppCheckbox, props, ref);
export const disclosureTree = (props) => probe(DisclosureButton, props);
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: webRoot, loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx' },
    define: { 'process.env.NODE_ENV': '"production"' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(webRoot, 'package.json')).href)});` },
    logLevel: 'silent',
});
const { renderCheckbox, renderDisclosure, checkboxTree, disclosureTree } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

/* The <input> element inside a rendered AppCheckbox tree. */
const inputOf = (tree) => (tree.type === 'input' ? tree : [].concat(tree.props.children).find((child) => child && child.type === 'input'));
const classesOf = (html, tag) => (html.match(new RegExp(`<${tag}[^>]*class="([^"]*)"`))?.[1] || '').split(' ').filter(Boolean);

test('AppCheckbox: a label.app-checkbox wraps the input; aria-label and extra props land on the input', () => {
    const html = renderCheckbox({ checked: true, onChange: () => {}, 'aria-label': 'Active: Sale achievement', name: 'active', className: 'tgx-check-cell' });
    assert.match(html, /^<label class="[^"]*"><input [^>]*\/><\/label>$/, html);
    assert.deepEqual(classesOf(html, 'label'), ['app-checkbox', 'app-checkbox--box-only', 'tgx-check-cell']);
    assert.deepEqual(classesOf(html, 'input'), ['app-checkbox__input']);
    assert.match(html, /<input [^>]*type="checkbox"/);
    assert.match(html, /<input [^>]*aria-label="Active: Sale achievement"/);
    assert.match(html, /<input [^>]*name="active"/);
    assert.match(html, /<input [^>]*checked=""/);
    assert.doesNotMatch(html, /app-checkbox__label/, 'no visible label span without label text');
});

test('AppCheckbox: visible label text renders in its own span and drops the box-only centring', () => {
    const html = renderCheckbox({ checked: false, onChange: () => {}, label: 'Include closed showrooms' });
    assert.match(html, /<span class="app-checkbox__label">Include closed showrooms<\/span><\/label>$/);
    assert.deepEqual(classesOf(html, 'label'), ['app-checkbox']);
    assert.doesNotMatch(html, /checked=""/);
});

test('AppCheckbox: disabled marks the root and disables the input', () => {
    const html = renderCheckbox({ checked: true, onChange: () => {}, disabled: true, 'aria-label': 'Scoring for QA1' });
    assert.ok(classesOf(html, 'label').includes('is-disabled'));
    assert.match(html, /<input [^>]*disabled=""/);
});

test('AppCheckbox inline: only the input, which is itself the .app-checkbox root (no nested label)', () => {
    const html = renderCheckbox({ inline: true, checked: true, onChange: () => {}, 'aria-label': 'Scoring for QA1', className: 'qa-extra' });
    assert.match(html, /^<input [^>]*\/>$/, html);
    assert.doesNotMatch(html, /<label/);
    assert.deepEqual(classesOf(html, 'input'), ['app-checkbox', 'app-checkbox--inline', 'app-checkbox__input', 'qa-extra']);
    assert.match(html, /aria-label="Scoring for QA1"/);
    const disabled = renderCheckbox({ inline: true, checked: false, onChange: () => {}, disabled: true, 'aria-label': 'Scoring for QA2' });
    assert.ok(classesOf(disabled, 'input').includes('is-disabled'));
    assert.match(disabled, /disabled=""/);
});

test('AppCheckbox: onChange receives (checked, event)', () => {
    for (const inline of [false, true]) {
        const calls = [];
        const input = inputOf(checkboxTree({ inline, checked: false, onChange: (...args) => calls.push(args) }));
        const event = { target: { checked: true } };
        input.props.onChange(event);
        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], true);
        assert.equal(calls[0][1], event, 'the event is passed through as the second argument');
    }
    /* Without onChange a change does not throw (an uncontrolled use). */
    assert.doesNotThrow(() => inputOf(checkboxTree({ defaultChecked: true })).props.onChange({ target: { checked: false } }));
});

test('AppCheckbox: indeterminate is set through the ref, and the forwarded ref still receives the node', () => {
    const objectRef = { current: null };
    const mixedNode = { indeterminate: false };
    inputOf(checkboxTree({ checked: false, onChange: () => {}, indeterminate: true }, objectRef)).ref(mixedNode);
    assert.equal(mixedNode.indeterminate, true);
    assert.equal(objectRef.current, mixedNode);

    const seen = [];
    const plainNode = { indeterminate: true };
    const callbackRef = (node) => seen.push(node);
    inputOf(checkboxTree({ inline: true, checked: true, onChange: () => {} }, callbackRef)).ref(plainNode);
    assert.equal(plainNode.indeterminate, false, 'indeterminate defaults to false');
    assert.deepEqual(seen, [plainNode]);
    /* React detaches with null; that must not throw. */
    assert.doesNotThrow(() => inputOf(checkboxTree({ checked: true, onChange: () => {} }, callbackRef)).ref(null));
});

test('DisclosureButton: a type=button with app-disclosure plus the page class, children rendered directly', () => {
    const html = renderDisclosure({ className: 'ledger-row__head', expanded: false, controls: 'ledger-row-2-detail' }, 'B02 · Beta');
    assert.match(html, /^<button [^>]*>B02 · Beta<\/button>$/);
    assert.match(html, /type="button"/);
    assert.deepEqual(classesOf(html, 'button'), ['app-disclosure', 'ledger-row__head']);
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /aria-controls="ledger-row-2-detail"/);
    assert.doesNotMatch(html, /disabled/);

    const tree = disclosureTree({ className: 'ledger-row__head', expanded: true, children: ['a', 'b'] });
    assert.equal(tree.type, 'button');
    assert.deepEqual(tree.props.children, ['a', 'b'], 'children are not wrapped, so a CSS-grid head keeps its grid items');
    assert.equal(tree.props['aria-expanded'], true);
});

test('DisclosureButton: aria-expanded is left off when expanded is undefined or null', () => {
    for (const expanded of [undefined, null]) {
        const html = renderDisclosure({ className: 'ledger-anomalies-card__head', expanded, disabled: true }, 'Anomalies · none');
        assert.doesNotMatch(html, /aria-expanded/, `expanded=${expanded}`);
        assert.doesNotMatch(html, /aria-controls/);
        assert.match(html, /disabled=""/);
    }
    assert.match(renderDisclosure({ expanded: true, controls: 'ledger-anomalies-body' }, 'x'), /aria-expanded="true"[^>]*aria-controls="ledger-anomalies-body"|aria-controls="ledger-anomalies-body"[^>]*aria-expanded="true"/);
    assert.deepEqual(classesOf(renderDisclosure({}, 'x'), 'button'), ['app-disclosure']);
});

test('DisclosureButton: type stays button and onClick passes through', () => {
    const html = renderDisclosure({ type: 'submit', expanded: false }, 'x');
    assert.match(html, /type="button"/);
    assert.doesNotMatch(html, /type="submit"/);
    const onClick = () => {};
    assert.equal(disclosureTree({ onClick, expanded: false, children: 'x' }).props.onClick, onClick);
});

test('shared index exports both, and shared.css styles them with theme tokens only', () => {
    const index = fs.readFileSync(path.join(webRoot, 'src/components/shared/index.js'), 'utf8');
    assert.match(index, /export \{ AppCheckbox \} from '\.\/AppCheckbox\.jsx';/);
    assert.match(index, /export \{ DisclosureButton \} from '\.\/DisclosureButton\.jsx';/);
    const css = fs.readFileSync(path.join(webRoot, 'src/components/shared/shared.css'), 'utf8');
    const rules = (pattern) => [...css.matchAll(new RegExp(`${pattern}[^{]*\\{([^}]*)\\}`, 'g'))].map((match) => match[1]);
    const checkboxRules = rules('\\.app-checkbox');
    const disclosureRules = rules(':where\\(\\.app-disclosure\\)');
    assert.ok(checkboxRules.length >= 5, 'AppCheckbox rules exist');
    assert.ok(disclosureRules.length >= 3, 'DisclosureButton rules exist');
    for (const body of [...checkboxRules, ...disclosureRules]) {
        assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|\d+px\b/i, `untokenised value in: ${body.trim()}`);
    }
    /* Ported: the gold action token has no Anvatrix name. The box must use
       the same token the Anvatrix form checkbox fills with when checked, so
       there is one checkbox colour; whether it is gold is the OQ-18 palette
       question pinned in design-docs-tokens.test.mjs. */
    const layer = fs.readFileSync(path.join(webRoot, 'src/anvatrix/layer.css'), 'utf8');
    const checkedToken = /\.ax-check-box:has\(input:checked\)\s*\{[^}]*background:\s*var\((--[a-z-]+)\)/.exec(layer)?.[1];
    assert.ok(checkedToken, 'the Anvatrix form checkbox fills from a token');
    assert.ok(checkboxRules.some((body) => new RegExp(`accent-color:\\s*var\\(${checkedToken}\\)`).test(body)), 'the box uses the checkbox action token');
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the focus ring reads the dedicated --color-focus token" (a focus-ring
       colour) — the owner's own design has no --color-focus token and draws
       both rings in its teal --brand. The colour is the owner's choice; a
       visible focus indicator is not, so both rings must still be a solid,
       non-zero outline in a theme token. */
    const FOCUS_RING = /outline:\s*[^;]*\bsolid\s+var\(--[\w-]+\)/;
    const checkboxFocus = /\.app-checkbox__input:focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] || '';
    const disclosureFocus = /:where\(\.app-disclosure\):focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] || '';
    assert.match(checkboxFocus, FOCUS_RING, 'the checkbox has a visible token focus ring');
    assert.match(disclosureFocus, FOCUS_RING, 'the disclosure head has a visible token focus ring');
    for (const ring of [checkboxFocus, disclosureFocus]) {
        assert.doesNotMatch(ring, /outline:\s*(none|0)\b/, 'the focus ring is never removed');
    }
    /* Both touch minimums live inside the shared phone query. */
    /* Indentation-agnostic since the Anvatrix reformat; same block. */
    const phone = css.match(/@media \(max-width: 767px\) \{\r?\n *\.app-input__action \{[\s\S]*?\r?\n\}/)?.[0] || '';
    assert.match(phone, /\.app-checkbox:not\(\.app-checkbox--inline\)\s*\{[^}]*min-height:\s*var\(--touch-target-min\)/);
    assert.match(phone, /:where\(\.app-disclosure\)\s*\{[^}]*min-height:\s*var\(--touch-target-min\)/);
});

/* ── CLEANUP-R3-G2-FU5: the five target-page disclosure heads ───────────── */

test('the target pages open their rows with a shared, named disclosure head', () => {
    const read = (file) => fs.readFileSync(path.join(webRoot, file), 'utf8').replace(/\r\n/g, '\n');
    /* Ported. Three pages still hand their heads to the shared DisclosureButton,
       each keeping its own page class (DisclosureButton renders children
       directly and .app-disclosure is a zero-specificity :where() reset, so a
       CSS-grid head keeps its grid items and its page rules win). The fourth,
       TargetDashboard, was rebuilt on the Anvatrix RecordList, whose row head
       is itself a disclosure button — checked separately below, against the
       same two duties: say whether it is open, and name what it opens. */
    /* PREMISE CHANGE (24-Sep-2026, owner direction for the Set Targets pages):
       Set RSO Targets and Set Showroom Targets are now one always-open card per
       RSO / showroom, so they have no disclosure head left to check. */
    const heads = [
        ['src/pages/targets/RsoIncentivePayout.jsx', ['tva-perf-head tva-perf-head--rso', 'tgx-shroom__head']],
    ];
    for (const [file, classes] of heads) {
        const source = read(file);
        assert.match(source, /import \{[^}]*\bDisclosureButton\b[^}]*\}\s*from\s*'\.\.\/\.\.\/components\/shared\/index\.js'/s,
            `${file} imports the shared component`);
        const carries = [...source.matchAll(/<DisclosureButton[\s\S]{0,200}?className=\{?[`"']([^`"'\n]*)/g)]
            .map((match) => match[1]);
        for (const className of classes) {
            /* The head is a DisclosureButton carrying that page class (an
               Anvatrix ax-list-head class may ride along with it). */
            assert.ok(carries.some((value) => value === className || value.split(' ').filter((c) => c !== 'ax-list-head').join(' ') === className),
                `${file}: .${className.split(' ').pop()} is a DisclosureButton (saw ${JSON.stringify(carries)})`);
        }
        for (const match of source.matchAll(/<DisclosureButton/g)) {
            let end = match.index;
            while (source[end] !== '>' || source[end - 1] === '=') end += 1;
            const tag = source.slice(match.index, end + 1);
            assert.match(tag, /expanded=\{/, `${file}: a head without expanded={} would drop aria-expanded`);
            /* aria-controls is named only while open, and the region it names
               must really be in the document: the Anvatrix pages keep every
               region mounted (collapsed by .ax-expand), so its id has to be
               rendered by the page — the premise the old `{open && (` check
               carried is now "the id resolves". */
            const controls = /controls=\{open \? ([^:]+?) : undefined\}/.exec(tag);
            assert.ok(controls, `${file}: aria-controls is named only while the region is open`);
            const idExpr = controls[1].trim();
            const rendered = idExpr.startsWith('`') ? `id={${idExpr}}` : `id={${idExpr}}`;
            assert.ok(source.includes(rendered), `${file}: the region ${idExpr} is rendered with that id`);
        }
        assert.doesNotMatch(source, /<button type="button" className="(?:tva-perf-head|tva-rso-head|tva-store-head|tgx-shroom__head)/,
            `${file}: no raw disclosure button is left`);
    }
    /* TargetDashboard: its rows are RecordList rows, and the RecordList head
       is the disclosure — open state AND the region it opens. */
    const dashboard = read('src/pages/targets/TargetDashboard.jsx');
    assert.match(dashboard, /import \{[^}]*\bRecordList\b[^}]*\} from '\.\.\/\.\.\/anvatrix\/Data\.jsx'/);
    assert.match(dashboard, /<RecordList\b/);
    assert.doesNotMatch(dashboard, /<button type="button" className="(?:tva-perf-head|tgx-shroom__head)/, 'no raw disclosure button');
    const data = read('src/anvatrix/Data.jsx');
    assert.match(data, /className="ax-list-head"\s+aria-expanded=\{open\}\s+aria-controls=\{bodyId\}/, 'the RecordList head says what it opens');
    assert.match(data, /<div className="ax-list-body" id=\{bodyId\}>/, 'and that region is always in the document');
    /* The page rules still win: .app-disclosure is only a :where() reset. */
    const shared = read('src/components/shared/shared.css');
    assert.match(shared, /:where\(\.app-disclosure\) \{/, 'the reset has zero specificity, so no page needs !important');
    /* targets-pages.css became the Anvatrix targets bridge. */
    const targets = read('src/anvatrix/targets-bridge.css');
    assert.doesNotMatch(targets, /\.app-disclosure/, 'and the targets stylesheet never has to fight it');
});

/* ── DESIGN-R2-G1-FU11 (part 1) / owner answer 20-Sep: one viewport hook ─── */

test('the compact-view breakpoint is defined once and imported, never copied', () => {
    const read = (file) => fs.readFileSync(path.join(webRoot, file), 'utf8').replace(/\r\n/g, '\n');
    /* It was written out three times (Dashboard.jsx, ShowroomTargetTable.jsx,
       and again for the Toaster placement). The owner settled it on 20-Sep:
       "one shared viewport hook serves the three fixtures"
       (docs/implementation/OWNER_DECISIONS_2026-09-14.md:164). */
    const hook = read('src/components/shared/useCompactView.js');
    assert.match(hook, /export const COMPACT_QUERY = '\(max-width: 47\.9375rem\)';/,
        '767px at the 16px root — the inclusive twin of the stylesheets\u2019 max-width: 767px blocks');
    assert.match(hook, /export const useCompactView = \(\) => \{/);
    assert.match(read('src/components/shared/index.js'), /export \{ COMPACT_QUERY, useCompactView \} from '\.\/useCompactView\.js';/);
    /* No second definition anywhere in web/src. */
    const srcRoot = path.join(webRoot, 'src');
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (
        entry.isDirectory() ? walk(path.join(dir, entry.name))
            : /\.(jsx|js)$/.test(entry.name) ? [path.join(dir, entry.name)] : []
    ));
    const copies = walk(srcRoot).filter((file) => file !== path.join(srcRoot, 'components', 'shared', 'useCompactView.js')
        && /const useCompactView = \(\) =>|const COMPACT_QUERY =/.test(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(copies.map((file) => path.relative(webRoot, file)), [], 'no module defines its own copy');
});
