/* Two Anvatrix defects found after the Cursor rewrite (fix pass A4).
 *
 * 1. Banner icon honesty. <Banner> in src/anvatrix/Data.jsx gave EVERY tone
 *    except `info` the `check` icon, so every red error banner in the app —
 *    "Could not load receipts" on a vendor order among them — wore a success
 *    tick. An error must never carry a success icon: `check` is for the
 *    success tone only, danger is a cross, warning a warning triangle.
 * 2. Theme storage. readTheme()/useTheme() in src/anvatrix/theme.js touched
 *    localStorage unguarded; in a private window or with site data blocked the
 *    accessor throws and the app could crash on load. Every read and write is
 *    now guarded and falls back to the default theme.
 *
 * The Banner is rendered on the server with the repo's esbuild (CSS as empty,
 * React bundled in); theme.js is imported directly with a stubbed window.
 * Nothing is written to disk, no browser, no server:
 *   node --test web/test/anvatrix-banner-theme.test.mjs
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

const bundle = buildSync({
    stdin: {
        contents: `import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Banner } from './src/anvatrix/Data.jsx';
export const render = (props) => renderToStaticMarkup(createElement(Banner, props));`,
        resolveDir: web,
        loader: 'jsx',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(web, 'package.json')).href)});` },
    logLevel: 'silent',
});
const { render } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

/* The icon paths, read from the icon set itself so a redrawn glyph still
   matches: the drawn `d` of each named icon. */
const icons = read('src/anvatrix/icons.jsx');
const glyph = (name) => {
    const match = icons.match(new RegExp(`\\n\\s*${name}: <path d="([^"]+)"`));
    assert.ok(match, `the icon set draws ${name}`);
    return match[1];
};
const CHECK = glyph('check');
const iconOf = (html) => {
    const box = html.match(/<div class="ax-banner-icon">([\s\S]*?)<\/div>/);
    assert.ok(box, 'the banner renders its icon box');
    return box[1];
};

test('an error (danger) banner never wears the success tick', () => {
    const html = render({ tone: 'danger', title: 'Could not load receipts', body: 'Try again.' });
    assert.match(html, /class="ax-banner ax-banner-danger"/);
    assert.match(html, /role="alert"/, 'an error is still announced as an alert');
    const icon = iconOf(html);
    assert.ok(!icon.includes(CHECK), `the danger banner draws no check (${icon})`);
    assert.ok(icon.includes(glyph('close')), 'it draws the cross');
});

test('a warning banner never wears the success tick either', () => {
    const icon = iconOf(render({ tone: 'warning', title: 'Some showrooms have no records' }));
    assert.ok(!icon.includes(CHECK), `the warning banner draws no check (${icon})`);
    assert.ok(icon.includes(glyph('warning')), 'it draws the warning triangle');
});

test('only the success tone draws the check; info and unknown tones draw the info mark', () => {
    assert.ok(iconOf(render({ tone: 'success', title: 'Saved' })).includes(CHECK), 'success is the one tick');
    assert.ok(iconOf(render({ title: 'Heads up' })).includes(glyph('info')), 'the default tone is info');
    assert.ok(iconOf(render({ tone: 'info', title: 'Heads up' })).includes(glyph('info')));
    for (const tone of ['neutral', 'brand', 'accent', 'something-new']) {
        const icon = iconOf(render({ tone, title: 'x' }));
        assert.ok(!icon.includes(CHECK), `${tone}: an unrecognised tone never falls back to the tick`);
        assert.ok(icon.includes(glyph('info')), `${tone}: it falls back to info`);
    }
});

test('source: the Banner icon comes from the tone map, and only success maps to check', () => {
    const data = read('src/anvatrix/Data.jsx');
    assert.match(data, /export const BANNER_ICONS = Object\.freeze\(\{ success: 'check', danger: 'close', warning: 'warning' \}\);/);
    assert.match(data, /<Icon name=\{bannerIcon\(tone\)\} size=\{20\} \/>/);
    assert.doesNotMatch(data, /tone === 'info' \? 'info' : 'check'/, 'the old every-other-tone-is-a-tick rule is gone');
});

/* ── theme.js ─────────────────────────────────────────────────────────── */

const withWindow = async (win, fn) => {
    const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const previous = globalThis.window;
    globalThis.window = win;
    try {
        return await fn();
    } finally {
        if (had) globalThis.window = previous; else delete globalThis.window;
    }
};
const throwingStorage = () => ({
    getItem() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    setItem() { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); },
});
const theme = await import(pathToFileURL(path.resolve(web, 'src/anvatrix/theme.js')).href);

test('a localStorage that throws on read still resolves the default theme', async () => {
    await withWindow({ localStorage: throwingStorage() }, () => {
        assert.doesNotThrow(() => theme.readTheme());
        assert.equal(theme.readTheme(), 'light');
        assert.equal(theme.readTheme(), theme.DEFAULT_THEME);
    });
});

test('a window whose localStorage accessor itself throws still resolves a theme', async () => {
    const win = {};
    Object.defineProperty(win, 'localStorage', { get() { throw new DOMException('Access is denied.', 'SecurityError'); } });
    await withWindow(win, () => {
        assert.equal(theme.readTheme(), 'light');
        assert.equal(theme.saveTheme('dark'), false, 'saving reports failure instead of throwing');
    });
});

test('a localStorage that throws on write never breaks a theme change', async () => {
    await withWindow({ localStorage: throwingStorage() }, () => {
        assert.doesNotThrow(() => theme.saveTheme('dark'));
        assert.equal(theme.saveTheme('dark'), false);
    });
});

test('a working localStorage still round-trips the saved theme, and junk reads as the default', async () => {
    const store = new Map();
    const storage = { getItem: (key) => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)) };
    await withWindow({ localStorage: storage }, () => {
        assert.equal(theme.readTheme(), 'light');
        assert.equal(theme.saveTheme('dark'), true);
        assert.equal(store.get(theme.THEME_KEY), 'dark');
        assert.equal(theme.readTheme(), 'dark');
        store.set(theme.THEME_KEY, '<script>');
        assert.equal(theme.readTheme(), 'light');
    });
});

test('source: every localStorage touch in theme.js sits inside a try block', () => {
    const source = read('src/anvatrix/theme.js');
    const touches = [...source.matchAll(/window\.localStorage\.\w+\(/g)];
    assert.ok(touches.length >= 2, 'reads and writes are found');
    for (const touch of touches) {
        const before = source.slice(0, touch.index);
        const tryAt = before.lastIndexOf('try {');
        const closeAt = before.lastIndexOf('} catch');
        assert.ok(tryAt >= 0 && tryAt > closeAt, `the localStorage call at offset ${touch.index} is guarded by try`);
    }
    assert.match(source, /setThemeState\(next\);\s*saveTheme\(next\);/, 'useTheme writes through the guarded saver');
});
