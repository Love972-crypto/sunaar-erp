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
    assert.ok(checkboxRules.some((body) => /accent-color:\s*var\(--color-accent-hover\)/.test(body)), 'the box uses the gold action token');
    assert.match(css, /\.app-checkbox__input:focus-visible\s*\{[^}]*var\(--color-focus\)/, 'the checkbox has a token focus ring');
    assert.match(css, /:where\(\.app-disclosure\):focus-visible\s*\{[^}]*var\(--color-focus\)/, 'the disclosure head has a token focus ring');
    /* Both touch minimums live inside the shared phone query. */
    const phone = css.match(/@media \(max-width: 767px\) \{\r?\n {4}\.app-input__action \{[\s\S]*?\r?\n\}/)?.[0] || '';
    assert.match(phone, /\.app-checkbox:not\(\.app-checkbox--inline\)\s*\{[^}]*min-height:\s*var\(--touch-target-min\)/);
    assert.match(phone, /:where\(\.app-disclosure\)\s*\{[^}]*min-height:\s*var\(--touch-target-min\)/);
});

/* ── CLEANUP-R3-G2-FU5: the five target-page disclosure heads ───────────── */

test('the four target pages open their rows with the shared DisclosureButton', () => {
    const read = (file) => fs.readFileSync(path.join(webRoot, file), 'utf8').replace(/\r\n/g, '\n');
    /* Five hand-rolled heads (a ghost AppButton and four raw <button>s, three
       of them without aria-controls) now use the shared component. Each keeps
       its own page class, because DisclosureButton renders children directly
       and .app-disclosure is a zero-specificity :where() reset, so a CSS-grid
       head keeps its grid items as direct children and its page rules win. */
    const heads = [
        ['src/pages/targets/TargetDashboard.jsx', ['tva-perf-head tva-perf-head--${kind}']],
        ['src/pages/targets/RsoIncentivePayout.jsx', ['tva-perf-head tva-perf-head--rso', 'tgx-shroom__head']],
        ['src/pages/targets/SetRsoTargets.jsx', ['tva-rso-head']],
        ['src/pages/targets/SetShowroomTargets.jsx', ['tva-store-head']],
    ];
    for (const [file, classes] of heads) {
        const source = read(file);
        assert.match(source, /import \{[^}]*\bDisclosureButton\b[^}]*\} from '\.\.\/\.\.\/components\/shared\/index\.js'/s,
            `${file} imports the shared component`);
        for (const className of classes) {
            /* The head is a DisclosureButton carrying that exact page class. */
            const head = source.slice(source.indexOf('<DisclosureButton'));
            assert.ok(source.includes(`<DisclosureButton`) && head.length > 0, `${file} renders a DisclosureButton`);
            const carries = [...source.matchAll(/<DisclosureButton[\s\S]{0,200}?className=\{?[`"']([^`"'\n]*)/g)]
                .map((match) => match[1]);
            assert.ok(carries.includes(className),
                `${file}: .${className.split(' ').pop()} is a DisclosureButton (saw ${JSON.stringify(carries)})`);
        }
        /* Every one of them states what it opens and whether it is open. The
           opening tag ends at the first '>' that is not the arrow of an inline
           `() =>` handler. */
        assert.ok(source.includes('{open && ('),
            `${file}: the premise of the rule below \u2014 each row's region is rendered only while open`);
        for (const match of source.matchAll(/<DisclosureButton/g)) {
            let end = match.index;
            while (source[end] !== '>' || source[end - 1] === '=') end += 1;
            const tag = source.slice(match.index, end + 1);
            assert.match(tag, /expanded=\{/, `${file}: a head without expanded={} would drop aria-expanded`);
            assert.match(tag, /controls=\{|controls="/, `${file}: aria-controls must name a real region`);
            /* Every one of these regions is animated in and out, so it is in the
               document only while the row is open. aria-controls is named on the
               same condition: an IDREF that resolves to nothing is an error, not
               a hint, and it is what a dangling controls={id} would leave behind. */
            assert.match(tag, /controls=\{open \? /,
                `${file}: aria-controls is named only while the region it names is in the document`);
        }
        assert.doesNotMatch(source, /<button type="button" className="(?:tva-perf-head|tva-rso-head|tva-store-head|tgx-shroom__head)/,
            `${file}: no raw disclosure button is left`);
    }
    /* The page rules still win: .app-disclosure is only a :where() reset. */
    const shared = read('src/components/shared/shared.css');
    assert.match(shared, /:where\(\.app-disclosure\) \{/, 'the reset has zero specificity, so no page needs !important');
    const targets = read('src/styles/targets-pages.css');
    assert.doesNotMatch(targets, /\.app-disclosure/, 'and targets-pages.css never has to fight it');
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
