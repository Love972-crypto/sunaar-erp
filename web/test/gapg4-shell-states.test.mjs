/* GAP-08 / GAP-09 / GAP-10 / GAP-11 — failure handling and the two missing
   phone layouts, proved without a browser.

   Everything that needs React is bundled in memory with the repo's esbuild
   (CSS as empty, one React copy shared with the renderer), exactly as
   section-card-controlled.test.mjs does. Nothing is written to disk and no
   request leaves the process.

     cd web && node --test test/gapg4-shell-states.test.mjs
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

import { readBlobError } from '../src/utils/workbookDownload.js';
import { getApiErrorMessage } from '../src/utils/errorText.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const { buildSync } = createRequire(import.meta.url)('esbuild');
const readSource = (relative) => fs.readFileSync(path.join(webRoot, relative), 'utf8');

const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useApiQuery, useApiQueries } from './src/hooks/useApiQuery.js';
import { ErrorBoundary } from './src/components/RouteErrorBoundary.jsx';

/* The server renderer runs no effects, so a query never fetches here. Both
   flags below only stop React Query from reporting an OPTIMISTIC "about to
   fetch on mount" state over the cache entry we deliberately put there; they
   change nothing about the mapping under test. */
const settled = { retry: false, retryOnMount: false, staleTime: Infinity };

const capture = async (build) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const read = await build(client);
    let captured = null;
    const Probe = () => { captured = read(); return null; };
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
    return captured;
};

/* A first load that fails outright: no cached data, so the page shows the
   single inline error. */
export const failedLoad = (rejection) => capture(async (client) => {
    await client.prefetchQuery({ queryKey: ['qa', 'load'], queryFn: () => Promise.reject(rejection), ...settled });
    return () => useApiQuery(['qa', 'load'], () => Promise.reject(rejection), settled);
});

/* A refresh that fails while the previously loaded figures stay on screen. */
export const failedRefresh = (rejection, loaded) => capture(async (client) => {
    let fail = false;
    const fetcher = async () => { if (fail) throw rejection; return loaded; };
    await client.prefetchQuery({ queryKey: ['qa', 'refresh'], queryFn: fetcher, ...settled });
    fail = true;
    await client.refetchQueries({ queryKey: ['qa', 'refresh'] });
    return () => useApiQuery(['qa', 'refresh'], fetcher, settled);
});

/* The parallel gate used by the Promise.all pages. */
export const failedParallel = (rejection) => capture(async (client) => {
    await client.prefetchQuery({ queryKey: ['qa', 'many'], queryFn: () => Promise.reject(rejection), ...settled });
    return () => useApiQueries([{ key: ['qa', 'many'], fetcher: () => Promise.reject(rejection), options: settled }]);
});

export const renderBoundaryFallback = () => {
    const boundary = new ErrorBoundary({ resetKey: '/stock/dashboard', children: null });
    boundary.state = { failed: true, resetKey: '/stock/dashboard' };
    return renderToStaticMarkup(boundary.render());
};

export const boundaryOf = () => ErrorBoundary;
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
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.join(webRoot, 'package.json')).href)});` },
    logLevel: 'silent',
});
const harness = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

/* An axios rejection exactly as the client produces one: the useful sentence
   is inside response.data, and err.message is the boilerplate staff were
   being shown instead. */
const axiosError = (status, body, message = `Request failed with status code ${status}`) => {
    const error = new Error(message);
    error.response = { status, data: body };
    return error;
};

/* ── GAP-11: useApiQuery is the single origin of the inline error copy ─── */

test('a failed load surfaces the server’s own sentence, never the axios boilerplate', async () => {
    const result = await harness.failedLoad(axiosError(503, { message: 'The sales report job is not running right now.' }));
    assert.equal(result.error, 'The sales report job is not running right now.');
    assert.equal(result.backgroundError, null, 'nothing is cached, so this is a load failure, not a stale-data notice');
    assert.equal(result.refreshError, result.error);
    assert.ok(!/status code/i.test(result.error), 'axios boilerplate never reaches the screen');
});

test('a status with no server body reads as a plain sentence, and a machine code is never left bare', async () => {
    const rateLimited = await harness.failedLoad(axiosError(429, ''));
    assert.equal(rateLimited.error, 'Too many attempts. Please wait a few minutes and try again.');

    /* A snake_case field name or a screaming code is the exact thing staff
       cannot act on; errorText.js turns it into words. */
    const coded = await harness.failedLoad(axiosError(422, { message: 'branch_id is required' }));
    assert.equal(coded.error, 'Branch is required');
    assert.ok(!coded.error.includes('branch_id'));
});

test('an offline browser says so instead of saying "Network Error"', async () => {
    const offline = new Error('Network Error');
    offline.code = 'ERR_NETWORK';
    const result = await harness.failedLoad(offline);
    assert.equal(result.error, 'No connection to the server. Check your internet and try again.');
});

test('a page that already cleaned its own error keeps its wording (the local wrappers stay correct)', async () => {
    const result = await harness.failedLoad(new Error('Could not load vendor turn.'));
    assert.equal(result.error, 'Could not load vendor turn.');
});

test('a failed refresh keeps the loaded figures and reports the friendly sentence separately', async () => {
    const result = await harness.failedRefresh(axiosError(500, { message: 'The report job stopped before it finished.' }), { value: 123.456 });
    assert.deepEqual(result.data, { value: 123.456 }, 'the loaded figures stay on screen');
    assert.equal(result.error, null, 'a background failure must not blank the region');
    assert.equal(result.backgroundError, 'The report job stopped before it finished.');
});

test('useApiQueries applies the same cleaning on all three of its error lines', async () => {
    const result = await harness.failedParallel(axiosError(502, ''));
    assert.equal(result.error, 'The server is not reachable right now. Please try again in a moment.');
    assert.equal(result.backgroundError, null);
    assert.equal(result.refreshError, result.error);
});

test('nothing in useApiQuery hands a raw rejection message to the screen any more', () => {
    const source = readSource('src/hooks/useApiQuery.js');
    assert.equal(/\?\.error\?\.message|r\.error\.message/.test(source), false,
        'every error line must go through getApiErrorMessage (friendly()), not error.message');
});

/* ── GAP-11: a refused download states the real reason ─────────────────── */

test('a vendor order export refused for size shows the server’s row limit, not a field-validation message', async () => {
    const serverSentence = 'The export is limited to 5,000 orders. Narrow the filters and export again.';
    /* Exactly what axios hands back for a blob request that failed: the JSON
       body arrives as an undecoded Blob. */
    const refusal = axiosError(422, new Blob([JSON.stringify({ code: 'EXPORT_TOO_LARGE', message: serverSentence })]));

    assert.equal(getApiErrorMessage(refusal, 'Download failed.'),
        'Some fields need fixing before this can be saved.',
        'without decoding, the 422 fallback describes the wrong problem entirely');

    const decoded = await readBlobError(refusal);
    assert.equal(getApiErrorMessage(decoded, 'Download failed.'), serverSentence,
        'the toast must tell the reader to narrow the dates');
});

test('the blob-carrying export handlers decode the body before formatting the toast', () => {
    /* GAP-11 leftovers, 21-Sep-2026: three more handlers joined the list -
       the dashboard showroom export and both exports on the order-exception
       queue. Each still shows its OWN fallback when the body is not JSON. */
    for (const [file, fallbacks, decoded] of [
        ['src/pages/vendors/VendorOrdersDashboard.jsx', ['Download failed.'], 1],
        ['src/pages/stock/components/BelowProductNormSection.jsx', ['config.exportError'], 1],
        ['src/pages/Dashboard.jsx', ['Could not export the dashboard. Try again.'], 1],
        ['src/pages/vendors/VendorOrderExceptions.jsx',
            ['Could not export the receipt register. Try again.', 'Could not export the exception queue. Try again.'], 2],
    ]) {
        const source = readSource(file);
        const calls = (source.match(/getApiErrorMessage\(await readBlobError\((?:err|error|failure)/g) || []).length;
        assert.equal(calls, decoded, `${file} decodes the blob body in every one of its export handlers`);
        assert.ok(/import \{ readBlobError \} from '[^']*workbookDownload\.js';/.test(source), `${file} imports the shared decoder`);
        /* Each fallback keeps its wording AND sits in a call that decoded first,
           so no download handler is left formatting an undecoded Blob. Other
           (non-blob) reads in the same file rightly keep the raw error. */
        for (const fallback of fallbacks) {
            assert.ok(source.includes(fallback), `${file} keeps its existing fallback string: ${fallback}`);
            const line = source.split(/\r?\n/).find((text) => text.includes(fallback) && text.includes('getApiErrorMessage'));
            assert.ok(line && line.includes('await readBlobError('),
                `${file}: the handler showing "${fallback}" must decode the blob body first`);
        }
    }
});

/* ── GAP-08: the error boundary ────────────────────────────────────────── */

test('the recovery block is plain language with a way back, and never the raw error', () => {
    const html = harness.renderBoundaryFallback();
    assert.match(html, /role="alert"/, 'the failure is announced');
    assert.match(html, /This screen could not open/);
    assert.match(html, /Reload the page/, 'the way back leads with a full-page reload');
    assert.ok(!/stack|componentStack|TypeError|undefined is not/i.test(html), 'no stack or raw error text on screen');
    /* A failed chunk stays cached for the life of the tab, so navigating back
       to the same menu item throws again. The copy must not suggest it. */
    assert.ok(!/another (page|screen|menu)|try a different/i.test(html), 'navigation is never offered as the cure');
    /* AppShell documents `.app-page-container` inside #main-content as the
       app's own "the page has rendered" signal (and route-suspense.browser.mjs
       waits on it). A screen that failed to open must never satisfy it. */
    assert.ok(!/app-page-container/.test(html), 'the recovery block is not a PageContainer');
});

test('the boundary catches, resets on a route change, and still reports the real error', () => {
    const ErrorBoundary = harness.boundaryOf();
    assert.deepEqual(ErrorBoundary.getDerivedStateFromError(new Error('chunk load failed')), { failed: true });

    assert.equal(ErrorBoundary.getDerivedStateFromProps({ resetKey: '/stock/dashboard' }, { failed: true, resetKey: '/stock/dashboard' }), null,
        'the SAME failed screen stays failed — React caches the failed chunk, only a reload clears it');
    assert.deepEqual(ErrorBoundary.getDerivedStateFromProps({ resetKey: '/sales/dashboard' }, { failed: true, resetKey: '/stock/dashboard' }),
        { failed: false, resetKey: '/sales/dashboard' }, 'a different route gets a clean mount');

    const logged = [];
    const original = console.error;
    console.error = (...args) => logged.push(args);
    try {
        const boundary = new ErrorBoundary({ resetKey: '/x', children: null });
        const real = new Error('Failed to fetch dynamically imported module');
        boundary.componentDidCatch(real, { componentStack: '\n    at StockDashboard' });
        assert.equal(logged.length, 1, 'the error is reported, never swallowed');
        assert.ok(logged[0].includes(real), 'the real error object reaches the console');
        assert.ok(logged[0].some((part) => typeof part === 'string' && part.includes('StockDashboard')), 'so does the component stack');
    } finally { console.error = original; }
});

test('the boundary wraps both the shell outlet and the unauthenticated routes', () => {
    const shell = readSource('src/components/AppShell.jsx');
    assert.match(shell, /<RouteErrorBoundary>\s*<Suspense fallback=\{<RouteContentSkeleton \/>\}>\s*<Outlet \/>/,
        'inside <main>, so the sidebar and topbar survive a failed screen');
    const main = readSource('src/main.jsx');
    assert.match(main, /<RouteErrorBoundary>\s*<App \/>\s*<\/RouteErrorBoundary>/);
    assert.ok(main.indexOf('<BrowserRouter>') < main.indexOf('<RouteErrorBoundary>'),
        'it sits inside the router so useLocation works');
});

/* ── GAP-09: the two tables that had no phone layout ───────────────────── */

test('every table on the sales category page supplies a phone card — including the one-row totals', () => {
    const source = readSource('src/pages/sales/SalesCategory.jsx');
    /* Ported. The Anvatrix page renders every table as a RecordList, which is
       ONE layout at every width: each row's figures are labelled facts
       ({ k, v }), so there is no separate phone card left to forget. The rule
       — no list on this page ever shows unlabelled figures on a phone — is
       checked on that shape: no AppDataTable is left, and every list the page
       mounts is built with labelled facts. */
    assert.doesNotMatch(source, /<AppDataTable\b/, 'no desktop-only table is left on the page');
    const lists = [...source.matchAll(/<RecordList items=\{(\w+)\}/g)].map((match) => match[1]);
    assert.ok(lists.length >= 9, `expected the page's lists, saw ${lists.length}`);
    const unlabelled = [];
    for (const name of new Set(lists)) {
        const at = source.search(new RegExp(`const ${name} = `));
        assert.ok(at >= 0, `${name} is built on the page`);
        const next = source.indexOf('\n    const ', at + 1);
        const builder = source.slice(at, next > at ? next : at + 1500);
        const facts = /facts:\s*(metricFacts\([^)]*\)|\[[\s\S]*?\n\s*\],)/.exec(builder);
        if (!facts) {
            unlabelled.push(name);
        } else if (facts[1].startsWith('[')) {
            const entries = facts[1].slice(1, -2).split('\n').map((line) => line.trim()).filter(Boolean);
            if (!entries.length || entries.some((line) => !/^(\{ k: ['\w]|\.\.\.metricFacts\()/.test(line))) unlabelled.push(name);
        }
    }
    assert.deepEqual(unlabelled, [], 'a list whose figures are not labelled facts');
    assert.match(source, /const metricFacts = \(row\) => \[\s*\{ k: 'Sales value'[^\n]*\n\s*\{ k: 'Distinct bills'[^\n]*\n\s*\{ k: 'Source lines'[^\n]*\n\s*\{ k: 'Average per bill'/,
        'the shared metric facts label all four metrics');

    /* The three one-row totals name their section and label all four metrics
       from the same fact list as the rows, so they cannot drift apart. */
    for (const [title, source_] of [['Selected category totals', 'range.totals'], ['Category context totals', 'range.trendTotals'], ['Showroom context totals', 'grid.grandTotal']]) {
        assert.ok(source.includes(`title: '${title}',`), `${title} carries its own title`);
        assert.ok(source.includes(`facts: metricFacts(${source_} || {}),`), `${title} is labelled from metricFacts`);
    }
});

test('the vendor ageing table labels every bucket and leads with Total and Overdue', () => {
    const source = readSource('src/pages/vendors/VendorOrdersDashboard.jsx');
    assert.match(source, /AGEING_LEAD_KEYS = \['total', 'overdue'\]/);
    /* Ported: the formatter dropped the trailing comma, and the phone card is
       now the Anvatrix RecordList row (title / facts) at every width. Same
       three properties: the title reuses the desktop renderer, the unlabelled
       meta slot stays unset, and every bucket keeps its header as its label. */
    assert.match(source, /ageingCardColumns = \[\s*\.\.\.columns\.slice\(1\)\.filter\(\(column\) => AGEING_LEAD_KEYS\.includes\(column\.key\)\),\s*\.\.\.columns\.slice\(1\)\.filter\(\(column\) => !AGEING_LEAD_KEYS\.includes\(column\.key\)\),?\s*\]/);

    const start = source.indexOf('facts: ageingCardColumns.map(');
    assert.ok(start > 0, 'the ageing rows are built from ageingCardColumns');
    const rowStart = source.lastIndexOf('<RecordList', start);
    const body = source.slice(rowStart, source.indexOf('/>', start));
    assert.ok(body.includes('title: columns[0].render(row)'), 'the title reuses the desktop renderer');
    assert.ok(!/\bmeta:/.test(body), 'the unlabelled meta slot stays unset — that slot caused half the bug');
    assert.match(body, /k: column\.header,\s*v: column\.render\(row\)/, 'every remaining column keeps its header as its label');
});

/* ── GAP-10: the vendor drawers ────────────────────────────────────────── */

test('the vendor drawers pass FormDrawer’s isDirty guard and route Cancel through it', () => {
    for (const file of ['src/pages/vendors/VendorsList.jsx', 'src/pages/vendors/VendorMyProducts.jsx']) {
        const source = readSource(file);
        assert.ok(!/window\.confirm|[^.\w]confirm\s*\(/.test(source), `${file}: a native confirm is forbidden in this app`);
        assert.ok(source.includes('discardConfirmLabel="Discard changes"'),
            `${file}: the org drawers' discard copy`);
        assert.ok(source.includes('discardCancelLabel="Keep editing"'), `${file}: "Keep editing" returns to the form`);
    }

    const vendors = readSource('src/pages/vendors/VendorsList.jsx');
    assert.match(vendors, /isDirty=\{dirty\}/);
    assert.match(vendors, /footer=\{\(\{ requestClose \}\) =>/, 'the footer Cancel gets the same prompt as Escape');
    assert.match(vendors, /onClick=\{requestClose\}/);
    assert.match(vendors, /const dirty = drawer\.open && vendorFormFingerprint\(form\) !== vendorFormFingerprint\(baseline\)/);

    const products = readSource('src/pages/vendors/VendorMyProducts.jsx');
    assert.equal((products.match(/isDirty=\{dirty\}/g) || []).length, 2, 'both the add and the edit drawer');
    /* Add product: a picked photo is unsaved work. Edit product: photos are
       already on the server, so only typed edits count. */
    assert.match(products, /const dirty = open && \(JSON\.stringify\(form\) !== JSON\.stringify\(baseline\) \|\| photos\.length > 0\)/);
    assert.match(products, /const dirty = open && editing && JSON\.stringify\(form\) !== JSON\.stringify\(baseline\)/);
});
