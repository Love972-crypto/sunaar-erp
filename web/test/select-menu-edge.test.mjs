/* A select menu near the right edge stays on screen (24-Sep-2026).
 *
 *   The owner's Showroom select sits at the right of the header. Its menu is at
 *   least 220px wide and started at the trigger's left edge, so it ran past the
 *   window ("kone me ghus gya"). placePop now shifts it left inside the viewport.
 *
 *   node --test web/test/select-menu-edge.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');
const bundle = buildSync({
    stdin: { contents: `export { placePop } from './src/anvatrix/Fields.jsx';`, resolveDir: path.resolve(here, '..'), loader: 'js' },
    bundle: true, format: 'esm', platform: 'node', write: false, jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(here, '..', 'package.json')).href)});` },
    logLevel: 'silent',
});
const { placePop } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const place = (rect, viewport = 1280) => {
    globalThis.window = { innerWidth: viewport, innerHeight: 800 };
    globalThis.document = { documentElement: { clientWidth: viewport } };
    const pop = { offsetHeight: 280, style: {} };
    placePop({ getBoundingClientRect: () => ({ ...rect, width: rect.right - rect.left }) }, pop);
    return { left: parseFloat(pop.style.left), width: parseFloat(pop.style.width) };
};

test('a narrow trigger at the right edge keeps its menu inside the window', () => {
    const { left, width } = place({ left: 1100, right: 1275, top: 60, bottom: 100 });
    assert.equal(width, 220);
    assert.ok(left + width <= 1280 - 8, `menu ends at ${left + width}`);
});

test('a trigger with room keeps its menu under its own left edge', () => {
    assert.deepEqual(place({ left: 300, right: 475, top: 60, bottom: 100 }), { left: 300, width: 220 });
});

test('a phone window never gets a menu wider than itself', () => {
    const { left, width } = place({ left: 8, right: 352, top: 60, bottom: 100 }, 360);
    assert.ok(left >= 8 && left + width <= 352, `${left} + ${width}`);
});

/* A menu taller than the room under its trigger stays inside the window
 * (4-Oct-2026).
 *
 *   The Draw date calendar of Scheme Calling, with its note and its
 *   "All draw dates" button, is about 370px tall. In a low window it was not
 *   flipped and ran past the lower edge, where a fixed menu cannot be scrolled
 *   to. placePop now holds its lower edge 4px inside the window.
 */
const placeTop = ({ top, bottom }, height, innerHeight) => {
    globalThis.window = { innerWidth: 1280, innerHeight };
    globalThis.document = { documentElement: { clientWidth: 1280 } };
    const pop = { offsetHeight: height, style: {} };
    placePop({ getBoundingClientRect: () => ({ left: 400, right: 600, width: 200, top, bottom }) }, pop);
    return parseFloat(pop.style.top);
};

test('a menu too tall for the room under its trigger keeps its lower edge inside the window', () => {
    const top = placeTop({ top: 274, bottom: 310 }, 370, 650);
    assert.equal(top, 276);
    assert.ok(top + 370 <= 650 - 4, `menu ends at ${top + 370}`);
});

test('a menu that fits under its trigger is where it was', () => {
    assert.equal(placeTop({ top: 100, bottom: 136 }, 300, 800), 140);
});

test('a menu whose trigger has left the window upwards still leaves with it', () => {
    assert.equal(placeTop({ top: -60, bottom: -24 }, 300, 800), -20);
});

test('a menu with more room above than below is still flipped above its trigger', () => {
    assert.equal(placeTop({ top: 600, bottom: 636 }, 300, 800), 296);
});
