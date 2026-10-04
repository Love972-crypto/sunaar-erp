/* The DateField extras behind the Scheme Calling "Draw date" filter
 * (4-Oct-2026): marks, marksLabel, openTo and clearLabel.
 *
 *   DateField is used all over the app, so the first thing pinned here is that
 *   a field given none of the four draws the calendar it always did. Then each
 *   extra, the sheet title, and the Tools date filter passing them through.
 *
 *   The picker opens from a click and draws through a portal, which a server
 *   render cannot do. The probe calls DateField inside its own render (so its
 *   hooks run), reads the element tree it returned and plays one scripted step
 *   per pass: a state change made during render is applied by the server's
 *   re-render. The open panel is then rendered to markup on its own.
 *
 *   Bundled in memory with the repo's esbuild (CSS as empty, React bundled
 *   in). Nothing is written to disk, no browser, no server:
 *     node --test web/test/anvatrix-date-field.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const read = (file) => fs.readFileSync(path.resolve(web, file), 'utf8').replace(/\r\n/g, '\n');
const { buildSync } = createRequire(import.meta.url)('esbuild');

const entry = `
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Tools } from './src/anvatrix/Chrome.jsx';
import { DateField } from './src/anvatrix/Fields.jsx';
import { PortalContext } from './src/anvatrix/theme.js';

const walk = (node, visit) => {
    if (node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((child) => walk(child, visit)); return; }
    visit(node);
    walk(node.props && node.props.children, visit);
};
export const findAll = (root, match) => {
    const found = [];
    walk(root, (element) => { if (match(element)) found.push(element); });
    return found;
};

/* A step is a function of the view (a click, a key) or the next props. */
export function drive(props, steps = []) {
    let index = 0;
    let current = props;
    let view = null;
    const Probe = () => {
        const [, again] = useState(0);
        const field = DateField(current);
        const [input, , sheet, portal] = field.props.children('date-field').props.children;
        view = { input, panel: sheet ? sheet.props.children : portal ? portal.children : null, sheetTitle: sheet ? sheet.props.title : null };
        if (index < steps.length) {
            const step = steps[index];
            index += 1;
            if (typeof step === 'function') step(view); else current = step;
            again((count) => count + 1);
        }
        return null;
    };
    /* createPortal only asks its target to look like an element. */
    renderToStaticMarkup(createElement(PortalContext.Provider, { value: { nodeType: 1 } }, createElement(Probe)));
    return { ...view, html: view.panel ? renderToStaticMarkup(view.panel) : null };
}

/* The props a Tools date item hands to its DateField. */
export function toolsDateProps(item) {
    let bar = null;
    const Probe = () => { bar = Tools({ selects: [item] }); return null; };
    renderToStaticMarkup(createElement(Probe));
    const [filter] = findAll(bar, (element) => Boolean(element.props && element.props.item));
    return filter.type(filter.props).props;
}
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: web, loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(web, 'package.json')).href)});` },
    logLevel: 'silent',
});
const { drive, findAll, toolsDateProps } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const open = (view) => view.input.props.onClick();
const press = (key) => (view) => view.input.props.onKeyDown({ key, preventDefault() {} });
const tap = (name) => (view) => findAll(view.panel, (element) => element.props?.['aria-label'] === name || element.props?.label === name)[0].props.onClick();

/* Every day button of an open panel: its number and its attributes. */
const dayButtons = (html) => [...html.matchAll(/<button type="button" class="ax-dp-day"([^>]*)>(\d+)<\/button>/g)]
    .map(([, attrs, day]) => ({ day: Number(day), attrs: Object.fromEntries([...attrs.matchAll(/ ([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])) }));
const monthShown = (html) => /<span class="ax-dp-switch">([^<]+)<\/span>/.exec(html)[1];

/* A window whose matchMedia answers the picker's own sheet query (<= 904px). */
const asSheet = (fn) => {
    const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const previous = globalThis.window;
    globalThis.window = { matchMedia: (query) => ({ matches: query === '(max-width: 904px)', addEventListener() {}, removeEventListener() {} }) };
    try {
        return fn();
    } finally {
        if (had) globalThis.window = previous; else delete globalThis.window;
    }
};

const MARKS = { '2026-10-10': '312 accounts', '2026-10-13': '1 account', '2026-11-03': '5 accounts' };
const NOTE = 'Marked dates have accounts in this list.';
const ALL = 'All draw dates';
const DAY_ATTRS = ['data-outside', 'data-today', 'data-range', 'aria-selected', 'disabled'];

test('a field given none of the new props draws the calendar it always did', () => {
    const fields = [
        { label: 'As of', value: '2026-10-10' },
        { label: 'Opening date', placeholder: 'Not set' },
        { ariaLabel: 'From', value: '2026-10-10', min: '2026-10-05', max: '2026-10-20' },
        { label: 'Window', range: true, start: '2026-10-05', end: '2026-10-20' },
        { label: 'Stamp', withTime: true, value: '2026-10-10' },
    ];
    for (const props of fields) {
        const { html } = drive(props, [open]);
        const days = dayButtons(html);
        assert.equal(days.length, 42, 'six weeks of days');
        for (const { day, attrs } of days) {
            assert.deepEqual(Object.keys(attrs).filter((name) => !DAY_ATTRS.includes(name)), [], `day ${day} carries no new attribute`);
        }
        assert.doesNotMatch(html, /ax-dp-note/, 'no note');
        assert.doesNotMatch(html, /ax-btn-ghost/, 'no clear button');
        assert.equal(html.includes('class="ax-pop-foot"'), Boolean(props.range || props.withTime), 'a foot only for the Done of a range or a timed date');
    }
    /* A plain day is the bare button it was (today's ring aside). */
    assert.match(drive(fields[0], [open]).html, /<button type="button" class="ax-dp-day"(?: data-today="true")?>9<\/button>/);
});

test('marks: a marked day carries data-has, a title and its full name; no other day changes', () => {
    const days = dayButtons(drive({ label: 'Draw date', value: '2026-10-13', marks: MARKS }, [open]).html);
    const marked = days.filter(({ attrs }) => 'data-has' in attrs);
    assert.deepEqual(marked.map(({ day, attrs }) => [day, attrs['data-has'], attrs.title, attrs['aria-label']]), [
        [10, 'true', '312 accounts', '10 Oct 2026, 312 accounts'],
        [13, 'true', '1 account', '13 Oct 2026, 1 account'],
        [3, 'true', '5 accounts', '3 Nov 2026, 5 accounts'],
    ]);
    /* The mark sits beside the states a day already has. */
    assert.equal(marked[1].attrs['aria-selected'], 'true', 'the selected day keeps aria-selected');
    assert.equal(marked[2].attrs['data-outside'], 'true', 'a marked day of the next month is still an outside day');
    const plain = days.filter(({ attrs }) => !('data-has' in attrs));
    assert.equal(plain.length, 39);
    assert.ok(plain.every(({ attrs }) => !('title' in attrs) && !('aria-label' in attrs)), 'an unmarked day keeps its number as its name');
});

test('marksLabel: one line under the day grid, only when there are marks', () => {
    const panel = (props) => drive({ label: 'Draw date', value: '2026-10-13', ...props }, [open]).html;
    assert.match(panel({ marks: MARKS, marksLabel: NOTE }),
        /<\/button><\/div><p class="ax-dp-note">Marked dates have accounts in this list\.<\/p><\/div>$/);
    assert.doesNotMatch(panel({ marks: {}, marksLabel: NOTE }), /ax-dp-note/, 'no marks, no note');
    assert.doesNotMatch(panel({ marksLabel: NOTE }), /ax-dp-note/);
    assert.doesNotMatch(panel({ marks: MARKS }), /ax-dp-note/, 'marks alone add no line');
});

test('clearLabel: a ghost button in the foot, only while a single date is selected', () => {
    const calls = [];
    const props = { label: 'Draw date', value: '2026-10-13', clearLabel: ALL, onChange: (value) => calls.push(value) };
    assert.match(drive(props, [open]).html,
        /<div class="ax-pop-foot"><button type="button" class="ax-btn ax-btn-ghost"><span>All draw dates<\/span><\/button><\/div><\/div>$/);
    const cleared = drive(props, [open, tap(ALL)]);
    assert.deepEqual(calls, [''], 'it hands back the empty date');
    assert.equal(cleared.panel, null, 'and closes the picker');

    assert.doesNotMatch(drive({ ...props, value: '' }, [open]).html, /ax-pop-foot|ax-btn-ghost/, 'nothing selected, nothing to clear');
    const range = drive({ label: 'Window', range: true, start: '2026-10-05', end: '2026-10-20', clearLabel: ALL }, [open]).html;
    assert.match(range, /<div class="ax-pop-foot"><button type="button" class="ax-btn ax-btn-primary"><span>Done<\/span><\/button><\/div><\/div>$/, 'a range keeps its Done alone');
    const timed = drive({ label: 'Stamp', withTime: true, value: '2026-10-13', clearLabel: ALL }, [open]).html;
    assert.match(timed, /<div class="ax-pop-foot"><button [^>]*ax-btn-ghost[^>]*><span>All draw dates<\/span><\/button><button [^>]*ax-btn-primary[^>]*><span>Done<\/span><\/button><\/div><\/div>$/);
});

test('openTo: the picker opens on the selected month, or on openTo with nothing selected', () => {
    const field = { label: 'Draw date', openTo: '2026-11-03', value: '' };
    const picked = { ...field, value: '2027-01-15' };
    const month = (props, steps) => monthShown(drive(props, steps).html);
    assert.equal(month(field, [open]), 'Nov 2026');
    assert.equal(month(picked, [open]), 'Jan 2027', 'a selected date comes first');
    assert.equal(month(field, [press('Enter')]), 'Nov 2026', 'the keyboard opens it the same way');
    assert.equal(month(field, [press(' ')]), 'Nov 2026');

    /* It is set when the picker opens, never while it is open. */
    assert.equal(month(field, [open, tap('Next month'), tap('Next month')]), 'Jan 2027');
    assert.equal(month(field, [open, tap('Previous month'), open]), 'Oct 2026', 'a click on the open field does not pull it back');
    assert.equal(month(picked, [open, tap('Next month'), field]), 'Feb 2027', 'nor does a value cleared while it is open');

    /* Opened again, it starts over: after stepping away, and after the value
       was chosen or cleared from outside. */
    assert.equal(month(field, [open, tap('Next month'), press('Escape'), open]), 'Nov 2026');
    assert.equal(month(field, [open, press('Escape'), picked, open]), 'Jan 2027');
    assert.equal(month(picked, [open, press('Escape'), field, open]), 'Nov 2026');
});

test('without openTo the calendar stays on the month it was left on, as before', () => {
    const field = { label: 'As of', value: '2026-10-10' };
    const month = (steps) => monthShown(drive(field, steps).html);
    assert.equal(month([open]), 'Oct 2026');
    assert.equal(month([open, tap('Next month'), press('Escape'), open]), 'Nov 2026');
    assert.equal(month([open, press('Escape'), { ...field, value: '2026-12-25' }, open]), 'Oct 2026');
    assert.equal(month([open, tap('Next month'), press('Escape'), { ...field, clearLabel: ALL, marks: MARKS, marksLabel: NOTE }, open]), 'Nov 2026',
        'the other three props never move it either');
});

test('the phone sheet is titled by the label, then the aria label, then "Date"', () => {
    const sheet = (props) => asSheet(() => drive(props, [open]));
    assert.equal(sheet({ label: 'From', ariaLabel: 'Window from' }).sheetTitle, 'From');
    assert.equal(sheet({ ariaLabel: 'Draw date' }).sheetTitle, 'Draw date', 'an unlabelled Tools date filter');
    assert.equal(sheet({}).sheetTitle, 'Date');
    /* The sheet holds the same panel: marks, note and clear button. */
    const { html } = sheet({ ariaLabel: 'Draw date', value: '2026-10-13', marks: MARKS, marksLabel: NOTE, clearLabel: ALL });
    assert.match(html, /^<div class="ax-dp" data-motion="in">/);
    assert.equal(dayButtons(html).filter(({ attrs }) => attrs['data-has'] === 'true').length, 3);
    assert.match(html, /<p class="ax-dp-note">[^<]+<\/p><div class="ax-pop-foot"><button [^>]*ax-btn-ghost/);
});

test('a Tools date filter passes the four props through, and only when it has them', () => {
    const onChange = () => {};
    const drawDate = toolsDateProps({
        key: 'drawDate', type: 'date', label: 'Draw date', placeholder: ALL, value: '2026-10-13',
        marks: MARKS, marksLabel: NOTE, openTo: '2026-10-10', clearLabel: ALL, onChange,
    });
    assert.equal(drawDate.marks, MARKS);
    assert.equal(drawDate.marksLabel, NOTE);
    assert.equal(drawDate.openTo, '2026-10-10');
    assert.equal(drawDate.clearLabel, ALL);
    assert.equal(drawDate.label, undefined, 'the bar shows no label');
    assert.equal(drawDate.ariaLabel, 'Draw date', 'so the aria label is what titles its sheet');
    assert.equal(drawDate.placeholder, ALL);
    assert.equal(drawDate.onChange, onChange);

    const from = toolsDateProps({ key: 'from', type: 'date', label: 'From', value: '2026-10-01', max: '2026-10-31', onChange });
    for (const name of ['marks', 'marksLabel', 'openTo', 'clearLabel']) assert.equal(from[name], undefined, `${name} stays off`);
    assert.equal(from.max, '2026-10-31');
});

test('source: the mark is drawn from tokens and never repaints a selected, other-month or blocked day', () => {
    const order = read('src/anvatrix/anvatrix.css');
    assert.ok(order.indexOf("@import './design/bundle.css';") < order.indexOf("@import './layer.css';"), 'layer.css loads after the bundle it extends');
    const layer = read('src/anvatrix/layer.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...layer.matchAll(/([^{}]*(?:\.ax-dp-day\[data-has="true"\]|\.ax-dp-note)[^{}]*)\{([^}]*)\}/g)]
        .map(([, selector, body]) => [selector.trim(), body]);
    assert.ok(rules.length >= 4, 'the mark, its colour, its dot and the note are styled');
    for (const [selector, body] of rules) {
        assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, `${selector}: no literal colour`);
        for (const [, value] of body.matchAll(/(?:^|[;\s])(?:color|background):\s*([^;]+);/g)) {
            assert.match(value, /^(?:var\(--[\w-]+\)|currentColor)$/, `${selector}: ${value} is a token`);
        }
    }
    const [ink] = rules.filter(([, body]) => /color:\s*var\(--brand-ink\)/.test(body));
    assert.ok(ink, 'a marked day takes the brand ink');
    for (const state of ['[aria-selected="true"]', '[data-outside="true"]', '[disabled]']) {
        assert.ok(/:not\(([^)]*)\)/.exec(ink[0])?.[1].includes(state), `the brand ink stays off ${state}`);
    }
    assert.match(rules.find(([selector]) => selector.endsWith('::after'))[1], /background:\s*currentColor;/, 'the dot follows the day\'s own colour');
    /* The bundle's own day and month rules are not edited for this. */
    assert.doesNotMatch(read('src/anvatrix/design/bundle.css'), /\.ax-dp-day\[data-has|\.ax-dp-note/);
});
