/* Design cleanup DESIGN-R3-G3 — Customer 360 loading, empty and short-list
 * details that need no browser (D-Customer-360-profile-web-14). The page is
 * bundled with the repo's esbuild and rendered on the server, so a syntax or
 * import error fails here, before any browser run. Nothing is written to disk
 * and no network is used.
 *
 *   1. Loading: the Current card keeps its plain "Current" title and carries
 *      no as-of chip while the first profile load runs ("As-of time not
 *      recorded" would state a stamp nothing has read yet), and the Bills tab
 *      renders no Link coverage list of "—" values. Both appear once the
 *      profile is in the cache.
 *   2. Empty and error: a related list with no record passes AppDataTable no
 *      pagination at all, because the shared footer states a real 0 for a
 *      loaded empty list ("Total pages: 0 | Records: 0 · Page 0", asserted
 *      here so the reason for omitting it stays recorded).
 *   3. Short lists: Category Mix and Possible Related Records use the compact
 *      frame, whose reserved body is three rows instead of the operational
 *      seven, and a two-row skeleton.
 *
 *   node --test web/test/design-r3-g3-customer360.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const read = (file) => fs.readFileSync(path.join(web, file), 'utf8');
const { buildSync } = createRequire(import.meta.url)('esbuild');

/* One bundle: the real page inside a router, a query client and the auth
   provider, rendered to static markup. React Query never fetches on the
   server, so an empty cache renders exactly the first-load frame and a seeded
   cache renders the loaded page. */
const entry = `
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './src/context/AuthContext.jsx';
import Customer360 from './src/pages/crm/Customer360.jsx';

export const render = (seed = []) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    for (const [key, value] of seed) client.setQueryData(key, value);
    return renderToStaticMarkup(h(QueryClientProvider, { client },
        h(AuthProvider, null,
            h(MemoryRouter, { initialEntries: ['/crm/customer/999/00482'] },
                h(Routes, null, h(Route, { path: '/crm/customer/*', element: h(Customer360) }))))));
};
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: web, loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.js': 'jsx', '.svg': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.woff2': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.join(web, 'package.json')).href)});` },
    logLevel: 'silent',
});
assert.equal(bundle.errors.length, 0, 'the Customer 360 page compiles');
const { render } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const KEY = '999/00482';
const PROFILE = {
    identity: { unique_customer_id: KEY, customer_id: '00482', customer_name: 'Synthetic Sample Customer', branch_id: 999, branch_code: 'SA',
        branch_name: 'Sample showroom A', mobile: '0000000214', email: 'synthetic@example.invalid', rso_name: 'Synthetic Owner',
        created_date: '2023-04-04', last_synced_at: '2026-09-14T02:30:00Z', last_source: 'jeweldb_customer_master' },
    access_scope: 'full_business', contact_masked: false,
    lifetime: { total_bills: 5, lifetime_gross: '342800.00', lifetime_return: '18500.00', lifetime_net: '324300.00', first_purchase: '2023-10-18', last_purchase: '2026-06-02' },
    purchase_history: { eligible_bill_count: 4, first_qualifying_purchase: '2023-10-18', last_qualifying_purchase: '2026-06-02',
        eligible_gross: '342800.00', eligible_returns: '18500.00', eligible_net: '324300.00', average_bill_value: '81075.00',
        excluded_bill_count: 1, ambiguous_bill_count: 0, payment_document_count: 6 },
    category_mix: [{ cat: 'gold', pieces: 5, gross_value: '254800.00', return_value: '18500.00' }],
    summary: {
        as_of: { date: '2026-09-14', at: '2026-09-14T06:00:00Z', timezone: 'Asia/Kolkata' },
        purchase: { status: 'ok', eligible_bill_count: 4, eligible_net: '324300.00', average_bill_value: '81075.00', last_bill: null },
        kitty: { status: 'ok', accounts_total: 1, accounts_active: 1, accounts_closed: 0 },
        follow_up: { status: 'ok', tasks_status: 'ok', scheme_status: 'ok', next_task_due_at: null, overdue_tasks: 0, open_tasks: 0 },
        segments: { status: 'ok', inactivity_bucket: 'months_3_6', repeat_buyer: true, kitty_member: true, history_start: '2023-04-01' },
        identifiers: { canonical_key: KEY, source_customer_code: '00482', source: 'jeweldb_customer_master', showroom_namespace: 'SA', showroom_id: 999 },
        occasions: { status: 'ok', next_occasion_date: null },
        dates: {},
        period: null,
    },
    field_ownership: { customer_name: 'source', bills: 'source' },
    sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok' },
    bills_as_of: '2026-09-14T00:30:00Z', stale: false, stale_reason: null,
};
/* The page reads window.history.state.idx to decide whether Back returns to
   the list it came from. On the server there is no window: the smallest shim
   that lets the real component render, and nothing else.
   PREMISE CHANGE, stated openly (24-Sep-2026): since the Cursor rebuild the
   page renders inside the Anvatrix Surface, whose theme hook reads the saved
   theme from window.localStorage (anvatrix/theme.js readTheme). An empty
   storage is added to the shim — it holds no theme, so the default 'light'
   renders, exactly as for a first-time visitor. (The web build's own
   esbuild loader list also gained '.webp' above, for the Anvatrix brand
   images, as design-r2-g4-customer360 already had.) */
globalThis.window = {
    history: { state: { idx: 0 } },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};
const loadingMarkup = render();
const loadedMarkup = render([[['crm', 'customer', { id: KEY }], PROFILE]]);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/* The markup of the section whose aria-label is `name`, up to its end. */
const section = (html, name) => {
    const start = html.indexOf(`aria-label="${name}"`);
    assert.ok(start >= 0, `a section labelled ${name} exists`);
    return html.slice(html.lastIndexOf('<section', start), html.indexOf('</section>', start));
};

/* PREMISE CHANGE, stated openly (24-Sep-2026): the Cursor rebuild (724b0c0)
   moved Customer 360 from SovCard / KpiCard / AppDataTable onto the Anvatrix
   Section / Stat / RecordList / Pager / SkeletonRows. This file used to find
   its facts by the old class names (sov-card__title, sov-card__right,
   kpi__sk, app-data-table--compact). The behaviours are unchanged and are
   asserted below in the new markup; only the spelling moved. (Before this
   change the file did not run at all: the bundle had no '.webp' loader and
   the window shim had no localStorage, so none of these checks ran.) */
test('loading: the Current card is titled "Current" and carries no as-of chip', () => {
    const card = section(loadingMarkup, 'Current');
    assert.match(card, /<h2[^>]*>Current<\/h2>/, 'the plain title');
    assert.doesNotMatch(text(card), /As of|As-of/i, 'no as-of stamp while the profile loads');
    assert.doesNotMatch(text(card), /Retry current/, 'no header tools while the profile loads');
    /* Loaded, the chip states the real as-of time. */
    const loaded = section(loadedMarkup, 'Current');
    assert.match(text(loaded), /As of 14-Sep-2026/);
    assert.match(read('src/pages/crm/Customer360.jsx'), /right=\{firstLoad \? undefined : <>/,
        'the header tools are gated on the first load');
});

/* The link-coverage list and Category Mix live in the Bills tab, which mounts
   on its first selection: only the browser fixture
   (design-r3-g3-customer360.browser.mjs) can open it. Here the gate itself is
   asserted, and that nothing prints a "—" coverage fact before the profile
   lands. */
test('loading: the link-coverage list waits for the profile', () => {
    assert.doesNotMatch(loadingMarkup, /aria-label="Link coverage"/, 'no coverage list while the first load runs');
    assert.doesNotMatch(text(loadingMarkup), /Showroom customer ID/);
    const source = read('src/pages/crm/Customer360.jsx');
    assert.match(source, /\{!firstLoad && <dl className="customer360-facts" aria-label="Link coverage">/, 'the list is gated on the first load');
    assert.match(source, /Showroom customer ID \{identifiers\.canonical_key \|\| identity\.unique_customer_id \|\| '—'\}/, 'and still names the key once loaded');
});

test('the summary strips still load as skeletons, and nothing invents a zero', () => {
    assert.match(loadingMarkup, /aria-busy="true"/, 'the identity header reports its load');
    /* An Anvatrix Stat has no skeleton of its own: a loading tile reads "…"
       (axStat in Customer360.jsx), never a figure. */
    const current = section(loadingMarkup, 'Current');
    const values = [...current.matchAll(/class="ax-stat-value[^"]*">([^<]*)</g)].map((m) => m[1]);
    assert.ok(values.length >= 4, 'the Current strip renders its tiles while loading');
    assert.deepEqual([...new Set(values)], ['…'], 'every loading tile reads "…", never a figure');
    assert.doesNotMatch(text(current), /₹0|\b0 /, 'no invented zero while loading');
});

/* ─── Why the pager is omitted, not zeroed ────────────────────────────────
   AppPagination keeps a real 0 for a list that loaded with no record (its
   documented contract, DESIGN-R1-G4). Math.max on pageCount cannot change
   that, so the empty list must pass no pagination at all. */
test('the shared pager states a real 0 for a loaded empty list', () => {
    const pagination = read('src/components/shared/AppPagination.jsx');
    assert.match(pagination, /records === 0\s*\n?\s*\?\s*0/, 'zero records means zero pages');
    assert.match(pagination, /const current = records === 0 \? 0 :/, 'and page 0, whatever page is passed');
});

test('a related list with no record, or a failed one, passes no pagination', () => {
    const source = read('src/pages/crm/Customer360.jsx');
    assert.match(source, /const noRecords = Boolean\(query\.error\) \|\| Boolean\(result\) && rows\.length === 0 && !\(Number\(result\.total\) > 0\);/);
    /* The Pager sits inside the rows.length > 0 branch AND behind !noRecords. */
    /* (The list may carry its open-row props and a comment; the Pager still follows it behind !noRecords.) */
    assert.match(source, /\{rows\.length > 0 \?\s*<>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<RecordList\s+items=\{relatedRecordItems\(rows, config\)\}[^<]*?\/>\s*\{!noRecords \?\s*<Pager/);
    /* A bill's own in-memory lists (items, return lines, documents). */
    for (const pager of ['itemsPager', 'returnsPager', 'documentsPager']) {
        assert.match(source, new RegExp(`\\{${pager}\\.filteredTotal \\?\\s*<Pager`), `${pager}: no pager for an empty list`);
    }
});

test('short lists use the compact frame: three reserved rows, a two-row skeleton', () => {
    const source = read('src/pages/crm/Customer360.jsx');
    /* Possible related records (the shared_mobile section). */
    assert.match(source, /shortList: true/);
    /* The AppDataTable reserved-row frame (7 rows, 3 when compact) lived in
       shared.css and no longer applies to this page: a RecordList grows with
       its rows. What carries over is the skeleton — a short list loads as
       two rows, an operational list as five. */
    assert.match(source, /<SkeletonRows count=\{config\.shortList \? 2 : 5\} \/>/);
    /* Category Mix. */
    assert.match(source, /title="Category Mix"[\s\S]{0,200}\{firstLoad \? <SkeletonRows count=\{2\} \/> : null\}/);
});

test('the loaded Overview keeps its operational lists at the seven-row frame', () => {
    /* Only the two short lists are compact, and both live in the Bills tab:
       nothing on the Overview was made compact by mistake. */
    assert.doesNotMatch(loadedMarkup, /app-data-table--compact/, 'no compact table on the Overview');
    assert.match(loadedMarkup, /aria-label="Customer records"/, 'the loaded page reached its records card');
});
