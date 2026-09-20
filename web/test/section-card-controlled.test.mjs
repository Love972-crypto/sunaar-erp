/* U116 (W6-07 follow-up 3) — SectionCard's optional controlled open state.
 *
 * SectionCard.jsx imports a stylesheet, so it is bundled in memory with the
 * repo's esbuild (CSS as empty, React bundled in) and rendered on the server.
 * Nothing is written to disk. Covers:
 *   - uncontrolled: defaultOpen decides the first render, as before;
 *   - controlled: `open` wins over defaultOpen in both directions, and
 *     aria-expanded follows it;
 *   - the header toggle calls onOpenChange(!open) in controlled mode (the
 *     caller decides what is rendered).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');

/* Everything that needs React lives in the bundle, so SectionCard's hooks and
   the renderer share one React copy. captureToggle renders a probe that calls
   SectionCard inside its own render and returns the header toggle's onClick. */
const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SectionCard } from './src/components/shared/SectionCard.jsx';
export const render = (props) => renderToStaticMarkup(
    createElement(SectionCard, { id: 'qa-section', title: 'QA section', ...props },
        createElement('p', null, 'Section body')));
export const captureToggle = (props) => {
    let onClick = null;
    const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(visit); return; }
        if (node.props?.className === 'sov-card__toggle') onClick = node.props.onClick;
        visit(node.props?.children);
    };
    const Probe = () => {
        const tree = SectionCard({ id: 'qa-section', title: 'QA section', children: 'x', ...props });
        visit(tree);
        return tree;
    };
    renderToStaticMarkup(createElement(Probe));
    return onClick;
};
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: path.resolve(here, '..'), loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx' },
    define: { 'process.env.NODE_ENV': '"production"' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(here, '..', 'package.json')).href)});` },
    logLevel: 'silent',
});
const { render, captureToggle } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const expanded = (html) => html.match(/aria-expanded="(true|false)"/)?.[1];
const hasBody = (html) => html.includes('Section body');

test('uncontrolled: defaultOpen decides the first render, as before', () => {
    const open = render({});
    assert.equal(expanded(open), 'true');
    assert.ok(hasBody(open));
    const closed = render({ defaultOpen: false });
    assert.equal(expanded(closed), 'false');
    assert.ok(!hasBody(closed));
});

test('controlled: open wins over defaultOpen in both directions', () => {
    const shut = render({ open: false, defaultOpen: true, onOpenChange: () => {} });
    assert.equal(expanded(shut), 'false');
    assert.ok(!hasBody(shut), 'a controlled closed card renders no body');
    const shown = render({ open: true, defaultOpen: false, onOpenChange: () => {} });
    assert.equal(expanded(shown), 'true');
    assert.ok(hasBody(shown), 'a controlled open card renders its body');
});

test('controlled: the header toggle asks the caller with onOpenChange(!open)', () => {
    const calls = [];
    captureToggle({ open: false, onOpenChange: (next) => calls.push(next) })();
    captureToggle({ open: true, onOpenChange: (next) => calls.push(next) })();
    assert.deepEqual(calls, [true, false]);
    /* Without onOpenChange a controlled card simply stays as given. */
    assert.doesNotThrow(() => captureToggle({ open: true })());
});
