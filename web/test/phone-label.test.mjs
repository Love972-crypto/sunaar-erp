/* One-line tile labels on a phone (owner decision 25-Sep-2026, "UI bahut hi
 * achha ho"): components/shared/PhoneLabel.jsx.
 *
 * phoneLabel(full, short) leaves a label alone when there is no short form,
 * and otherwise shows the short form while the full label stays for a screen
 * reader (visually hidden text, or the only text an abbreviation leaves to a
 * screen reader) and as the hover title. The Home and Sales Dashboard phone
 * forms are each part of, or a known abbreviation of, their full label.
 *
 * Rendered on the server with the repo's esbuild (CSS as empty, React bundled
 * in), as anvatrix-exact-figure.test.mjs does. No browser, no server:
 *   node --test web/test/phone-label.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PHONE_LABELS } from '../src/pages/homeDashboardModel.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const { buildSync } = createRequire(import.meta.url)('esbuild');

const bundle = buildSync({
    stdin: {
        contents: `import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Stat } from './src/anvatrix/Data.jsx';
import { phoneLabel } from './src/components/shared/PhoneLabel.jsx';
export { phoneLabel };
export const stat = (props) => renderToStaticMarkup(createElement(Stat, props));`,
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
const { phoneLabel, stat } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const eyebrow = (label) => {
    const match = stat({ label, value: '₹1' }).match(/<div class="ax-stat-eyebrow">([\s\S]*?)<\/div><div class="ax-stat-value/);
    assert.ok(match, 'the tile renders its label');
    return match[1];
};
const HIDDEN = /<span style="[^"]*clip-path:inset\(50%\)[^"]*">([^<]*)<\/span>/g;
/* What a sighted reader sees: the markup without its visually hidden or
   aria-hidden-free hidden spans. */
const seen = (html) => html.replace(HIDDEN, '').replace(/<[^>]+>/g, '');
/* What the label's text is (textContent): every text node. */
const text = (html) => html.replace(/<[^>]+>/g, '');
/* What a screen reader reads: aria-hidden text left out, spaces collapsed and
   trimmed as an accessible name is. */
const spoken = (html) => html.replace(/<span aria-hidden="true">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ').trim();

test('no short form, or a wide screen, leaves the label exactly as it was', () => {
    assert.equal(phoneLabel('Today · My sales', null), 'Today · My sales');
    assert.equal(phoneLabel('Today · My sales', false), 'Today · My sales');
    assert.equal(phoneLabel('Return ratio', 'Return ratio'), 'Return ratio');
    assert.equal(eyebrow(phoneLabel('Return ratio', false)), 'Return ratio');
});

test('a short form inside the full label hides the rest visually and keeps the full text', () => {
    const today = eyebrow(phoneLabel('Today · My sales', 'Today'));
    assert.equal(seen(today), 'Today');
    assert.equal(text(today), 'Today · My sales', 'the label text is still the full label');
    assert.equal(spoken(today), 'Today · My sales');
    assert.match(today, /title="Today · My sales"/);
    const mtd = eyebrow(phoneLabel('MTD · Month to date · My sales', PHONE_LABELS.mtd));
    assert.equal(seen(mtd), 'Month to date');
    assert.equal(text(mtd), 'MTD · Month to date · My sales');
    /* The hidden text keeps its spaces and is an inline box: no extra line. */
    assert.match(mtd, /white-space:pre/);
    assert.match(mtd, /display:inline-block/);
    assert.doesNotMatch(mtd, /position:absolute|sr-only/);
});

test('an abbreviation is hidden from a screen reader, which reads the full label', () => {
    const accounts = eyebrow(phoneLabel('New accounts · FTD', 'New a/c · FTD'));
    assert.equal(seen(accounts), 'New a/c · FTD');
    assert.equal(spoken(accounts), 'New accounts · FTD');
    assert.match(accounts, /title="New accounts · FTD"/);
    /* Copy or find in page: the two forms are separated, never run together
       ("New a/c · FTDNew accounts · FTD"). The space is inside the clipped
       box, so the tile shows no extra width. */
    assert.equal(text(accounts), 'New a/c · FTD New accounts · FTD');
    assert.match(accounts, /clip-path:inset\(50%\)[^"]*"> New accounts · FTD<\/span>/);
});

test('the Home and Sales Dashboard phone forms fit a half-width 360px tile and stay part of their full label', () => {
    const FULL = {
        mtd: 'MTD · Month to date',
        shortfall: 'Target shortfall and run-rate',
        conversion: 'Customer ID conversion',
        selectedPeriod: 'Selected period · Net sale',
        /* The RSO's scope words, which move from the label to the caption. */
        mySales: 'Today · My sales',
    };
    assert.deepEqual(Object.keys(PHONE_LABELS).sort(), Object.keys(FULL).sort());
    for (const [key, short] of Object.entries(PHONE_LABELS)) {
        assert.ok(short.length <= 16, `${key}: "${short}" fits about 17 capitals`);
        assert.ok(FULL[key].includes(short), `${key}: "${short}" is part of "${FULL[key]}"`);
    }
    for (const page of ['src/pages/Dashboard.jsx', 'src/pages/sales/SalesDashboard.jsx']) {
        const source = readFileSync(path.join(web, page), 'utf8');
        assert.match(source, /import \{ phoneLabel \} from '\.\.\/(?:\.\.\/)?components\/shared\/PhoneLabel\.jsx';/, `${page} uses phoneLabel`);
        /* Kitty tiles take the model's phone label on a phone only. */
        assert.match(source, /label=\{phoneLabel\(stat\.label, compactView && stat\.phoneLabel\)\}/, `${page}: Kitty labels`);
        /* The RSO's "My sales" moves to the caption on a phone, never dropped. */
        assert.match(source, /const phoneScope = compactView && ownSales;/, `${page}: My sales scope on a phone`);
        assert.match(source, /PHONE_LABELS\.mySales/, `${page}: My sales in the caption`);
    }
});
