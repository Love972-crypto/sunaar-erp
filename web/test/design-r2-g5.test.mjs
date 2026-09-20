/* DESIGN-R2-G5: approved-canvas deviations fixed in the order exception queue,
 * the norm order drawer, the table type scale and the Pearl tokens. Reads
 * source files only; nothing is written to disk.
 *   node --test web/test/design-r2-g5.test.mjs
 * The rendered twins are web/test/order-exceptions.browser.mjs (owner tab
 * names, order-line facts, the export label, 13px / 11px table type at 768
 * and 1024) and web/test/norm-orders.browser.mjs (the drawer footer); the
 * server side is backend/test/orderExceptionsTabsLines.test.js. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const exceptions = read('src/pages/vendors/VendorOrderExceptions.jsx');
const service = read('../backend/src/services/orderExceptions.service.js');
const theme = read('src/styles/theme.css');
const targets = read('src/styles/targets.css');
const responsive = read('src/styles/responsive-system.css');
const icons = read('src/components/ui/Icons.jsx');
const indexHtml = read('index.html');
const manifest = JSON.parse(read('public/manifest.webmanifest'));
const normJsx = read('src/components/stock/NormOrderDrawer.jsx');

/* The page's TYPE_LABELS object, as { type: label }. */
const pageLabels = () => {
    const block = exceptions.match(/const TYPE_LABELS = \{([\s\S]*?)\n\};/)[1];
    return Object.fromEntries([...block.matchAll(/^\s*(\w+): '([^']+)',/gm)].map((match) => [match[1], match[2]]));
};
/* The server's labels: EXCEPTION_TAB_LABELS resolved through each type's tab. */
const serverLabels = () => {
    const tabBlock = service.match(/export const EXCEPTION_TAB_LABELS = Object\.freeze\(\{([\s\S]*?)\n\}\);/)[1];
    const tabs = Object.fromEntries([...tabBlock.matchAll(/^\s*(\w+): (?:'([^']+)'|`([^`]+)`),/gm)]
        .map((match) => [match[1], (match[2] ?? match[3]).replace(/\$\{plural\(\w+, 'day'\)\}/, (text) => text)]));
    const metaBlock = service.match(/export const EXCEPTION_TYPE_META = Object\.freeze\(\{([\s\S]*?)\n\}\);/)[1];
    return Object.fromEntries([...metaBlock.matchAll(/^\s*(\w+):\s+typeMeta\('(\w+)'/gm)].map((match) => [match[1], tabs[match[2]]]));
};

test('D-Order-exceptions-VendorO-7: the page mirrors the server’s owner-facing names and tabs', () => {
    const page = pageLabels();
    const server = serverLabels();
    const plainServer = Object.fromEntries(Object.entries(server).filter(([, label]) => !label.includes('${')));
    for (const [type, label] of Object.entries(plainServer)) assert.equal(page[type], label, `${type} mirrors the server label`);
    assert.equal(page.receipt_exception, 'Receipt issues');
    assert.equal(page.receipt_awaiting_verification, 'Receipt issues');
    assert.equal(page.advance_direct_done, 'Advance orders');
    assert.equal(page.cancellation_requested, 'Cancellation requests');
    /* Merged tabs send both type keys; the screen never adds counts itself. */
    assert.match(exceptions, /tabDef\('receipt_issues', \['receipt_exception', 'receipt_awaiting_verification'\]\)/);
    assert.match(exceptions, /tabDef\('advance_orders', \['advance_direct_done', 'advance_cancelled_after_ho'\]\)/);
    assert.match(exceptions, /summary\?\.tabs\?\.length/);
    assert.match(exceptions, /count: single && single\.available !== false \? single\.count : null/, 'an older summary never sums on the client');
    assert.match(exceptions, /type: selectedTypes \|\| undefined/);
    assert.match(service, /tabs: exceptionTabsOf\(types\)/);
    for (const old of ['Completed, not received', 'Capacity rejection\'', 'Order lines without commitments\'', 'Commitments on a changed norm scope\'']) {
        assert.ok(!exceptions.includes(`: '${old.replace(/'$/, '')}'`), `the page no longer labels a tab ${old}`);
    }
});

test('D-Order-exceptions-VendorO-9: advance and cancellation copy follows the server', () => {
    assert.match(exceptions, /advance_cancelled_after_ho: 'Advance orders cancelled after vendor dispatch\. Their disposition \(returned to vendor, kept at HO or moved to showroom stock\) needs confirming\.'/);
    assert.match(exceptions, /cancellation_requested: 'A cancellation was requested after the vendor confirmed the order\. An approver finalises or declines it on the order\.'/);
    assert.doesNotMatch(exceptions, /after HO receipt|reached head office/);
    assert.match(exceptions, /tabDef\('cancellation_requests', \['cancellation_requested'\]\)/, 'the cancellation type is in the fixed tabs, so it survives a failed summary');
});

test('D-Order-exceptions-VendorO-8 and -11: line columns only on order-line tabs; the export states its size', () => {
    assert.match(exceptions, /const LINE_TYPES = \['legacy_commitment_missing', 'commitment_scope_drift', 'cap_rejection'\];/);
    assert.match(exceptions, /\.\.\.\(lineTab \? \[\{ key: 'product', header: 'Product · slab', render: productCell \}\] : \[\]\)/);
    assert.match(exceptions, /\.\.\.\(lineTab \? \[\{ key: 'effect', header: 'Effect'/);
    assert.match(exceptions, /key: 'record', header: 'Record'/, 'rows stay grouped, so Record keeps its heading');
    assert.match(exceptions, /key: 'impact',\s+header: 'Pieces'/, 'and Pieces keeps its heading');
    assert.match(exceptions, /const NOT_RECORDED = 'Not recorded';/);
    assert.match(exceptions, /exportTotal != null \? `Export all \$\{fullN\(exportTotal\)\}` : 'Export'/);
    assert.doesNotMatch(exceptions, /Export this queue/);
});

test('D-tokens-17: tablets and phones never lower the 13px cells or 11px headers', () => {
    const blocks = code(responsive);
    const root = blocks.slice(0, blocks.indexOf('@media'));
    assert.match(root, /--fs-table-cell-compact:\s*0\.8125rem;/);
    assert.match(root, /--fs-table-header-compact:\s*0\.6875rem;/);
    const tablet = blocks.slice(blocks.indexOf('@media (min-width: 768px) and (max-width: 1024px)'));
    const tabletRoot = tablet.slice(0, tablet.indexOf('}'));
    assert.doesNotMatch(tabletRoot, /--fs-table-(cell|header)-compact/);
    const phone = blocks.slice(blocks.indexOf('@media (max-width: 767px)'));
    const phoneRoot = phone.slice(0, phone.indexOf('}'));
    assert.doesNotMatch(phoneRoot, /--fs-table-header-compact/);
    for (const match of phoneRoot.matchAll(/--fs-table-cell-compact:\s*([^;]+);/g)) assert.equal(match[1].trim(), '0.8125rem');
    assert.doesNotMatch(code(responsive), /0\.78125rem|0\.65625rem/);
});

test('D-tokens-18: no off-sheet canvas literal, a neutral --surface-3, no gold text in targets.css', () => {
    assert.match(theme, /--color-canvas-very-subtle: var\(--color-ice-50\);/);
    assert.doesNotMatch(code(theme), /#f3f5f7/i);
    assert.match(theme, /--surface-3: var\(--color-surface-inset\);/);
    const css = code(targets);
    assert.doesNotMatch(css, /(^|[^-])color:\s*var\(--color-accent\)/m, 'gold text uses --color-accent-active');
    assert.doesNotMatch(css, /border(-bottom)?-color:\s*var\(--color-accent\)/, 'gold rules use --color-accent-hover');
    const chip = css.match(/\.tva-chip \{([^}]*)\}/)[1];
    assert.match(chip, /background: var\(--color-surface-inset\);/);
    assert.match(chip, /color: var\(--color-text-soft\);/);
});

test('D-tokens-19: browser chrome is the pearl canvas', () => {
    const canvas = theme.match(/--color-neutral-50:\s*(#[0-9a-f]{6});/i)[1].toLowerCase();
    assert.equal(canvas, '#f7f7f5');
    assert.match(theme, /--color-canvas: var\(--color-neutral-50\);/);
    assert.equal(indexHtml.match(/<meta name="theme-color" content="([^"]+)"/)[1].toLowerCase(), canvas);
    assert.match(indexHtml, /--color-canvas \(--color-neutral-50/, 'the comment names the token');
    assert.equal(manifest.theme_color.toLowerCase(), canvas);
    assert.equal(manifest.background_color.toLowerCase(), canvas);
    /* D-tokens-20: the owner kept the Anvatrix tab icon, title and credit (U240). */
    assert.match(indexHtml, /href="\/brand\/anvatrix\.svg"/);
});

test('D-tokens-21: no gem, ring or sparkle icon is exported or imported', () => {
    assert.doesNotMatch(icons, /export const Icon(Gem|Ring|Sparkle)\b/);
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const target = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
        if (entry.isDirectory()) return walk(target);
        return /\.(jsx?|mjs)$/.test(entry.name) ? [target] : [];
    });
    const users = [...walk(new URL('../src/', import.meta.url)), ...walk(new URL('./', import.meta.url))]
        .filter((file) => !file.pathname.endsWith('/design-r2-g5.test.mjs'))
        .filter((file) => /\bIcon(Gem|Ring|Sparkle)\b/.test(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(users.map((file) => file.pathname), []);
});

test('D-Norm-coverage-to-order-t-11: canvas drawer copy with the vendor count in the footer', () => {
    assert.match(normJsx, /title: `Order from norm · \$\{\[selection\.productName, slab\]\.filter\(Boolean\)\.join\(' '\)\}`/);
    assert.match(normJsx, /sub: \[selection\.branch\.code, selection\.categoryLabel, MEASURE_BASIS\[selection\.unit\], 'pieces'\]/);
    assert.match(normJsx, /new Set\(plannedItems\.map\(item => item\.product\.vendor_id\)/);
    assert.match(normJsx, /`Selected \$\{pcs\(planned\)\} pcs for this slab · \$\{pcs\(plannedVendors\)\} vendor\$\{plannedVendors === 1 \? '' : 's'\}`/);
});
