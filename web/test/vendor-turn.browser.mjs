/* W6-05 — Vendor Turn browser fixture (UIA-09, UIA-10, UIA-20, UIA-22),
 * redrawn for the owner's "decision first" layout (24-Sep-2026).
 *
 * Every /api call is intercepted with synthetic data; nothing reaches a
 * backend. Run from the repository root against a local Vite server:
 *   SUNAAR_QA_BASE=http://127.0.0.1:5304 \
 *   SUNAAR_QA_NODE_MODULES=<playwright node_modules> \
 *   node web/test/vendor-turn.browser.mjs
 * SUNAAR_QA_EVIDENCE_DIR (default: the canonical evidence folder) receives the
 * JSON report.
 *
 * Covers: static source guards (no raw control markup, no hex/gradient/second
 * font in the page or its stylesheet, no dead .vtx-foot, the same three API
 * calls); shared controls (no <select>, shared date fields, one RecordList
 * instead of a button-with-role=row); the five verdict buckets on top (owner,
 * 24-Sep-2026: All / Fast / OK / Slow / Dead, each with its vendor count AND
 * ₹ stuck at once from the server's summary.buckets — a partial ₹ total says
 * "n of m vendors", an unknown one "Not reported", a real ₹0 stays ₹0; the
 * tiles never change when a tile is selected, not even while its list loads;
 * a click filters, a second click, the chip or All clears; the Dead bucket
 * filters to the Dead vendors, whose pill reads "Dead"); one row per vendor with a
 * turn bar relative to the best vendor on screen, ₹ stuck, sell-through,
 * rotation and verdict, and a sortable column head; missing figures shown as
 * "Not reported" and never ₹0/0.0%, a measured zero kept, a net-negative
 * revenue kept negative; a failed category breakdown as a role=alert with a
 * working Retry (never "No activity"); a failed background refresh as a
 * role=status stale note while the freshness line reads "updated"; one error
 * surface with no toast; keyboard expansion on a real disclosure button; the
 * page's own vertical rhythm; a failed load after a filter change shown as the
 * list's error state rather than the previous filters' rows under a stale
 * note; the "How this is worked out" disclosure and the one-font (Roboto
 * Condensed) calculation guide; the min-pieces validation error instead of
 * silent coercion; the filter bar (owner, 24-Sep-2026: "these go up and
 * down"): every field labelled, every control on the same top edge at the
 * same height, hints under the bar, a field error never moving a control,
 * one field per row on a phone behind a Filters button; and the buckets
 * (one row of five equal tiles on a desktop; All across the top and the four
 * verdicts in one row on a tablet, two by two on a phone; every row the same
 * height; each tile's count and ₹ figure on one line, production-sized
 * numbers included) and stacked
 * rows, 44px targets on a touch page and no horizontal overflow at
 * 360/390/430/768/1024/1280/1440/1920. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { assertOneLineLabels } from './helpers/label-lines.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(
    process.env.SUNAAR_QA_NODE_MODULES
        || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules',
    'playwright',
));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'vendor-turn-failure.png');
const widths = [360, 390, 430, 768, 1024, 1280, 1440, 1920];
const report = { fixtureOnly: true, checks: [], viewports: [], errors: [], requests: [] };
const check = (name) => report.checks.push(name);

/* ─── Static source guards ─────────────────────────────────────────── */
const source = (file) => fs.readFile(path.resolve(file), 'utf8');
const pageSource = await source('web/src/pages/sales/VendorTurnDashboard.jsx');
assert.doesNotMatch(pageSource, /<(input|button|select|textarea)\b/, 'Vendor Turn uses shared controls only — no raw control markup.');
assert.doesNotMatch(pageSource, /type="date"|className="sov-date"|sov-iconbtn|sov-chip/, 'No raw date control or sales-overview raw-control classes.');
assert.doesNotMatch(pageSource, /#[0-9a-fA-F]{3,8}\b|rgba?\(|linear-gradient/, 'No inline hex, rgba or gradient in the page.');
/* Batch 18: the app font is Roboto Condensed (tokens.css --font-sans, with
   its own "Arial Narrow" fallback); the guide mirrors that stack exactly. */
assert.doesNotMatch(pageSource, /Segoe UI|Courier New|Helvetica|\bArial\b(?! Narrow)/, 'No second font family in the page.');
assert.match(pageSource, /--guide-font: "Roboto Condensed", "Arial Narrow", system-ui, sans-serif;/, 'The guide uses the app font stack.');
assert.doesNotMatch(pageSource, /window\.confirm|role="row"/, 'No native confirm and no button with role=row.');
assert.doesNotMatch(pageSource, /toast\.error\(vtQ\.error|if \(vtQ\.error\) toast/, 'The list error is not toasted.');
assert.match(pageSource, /breakdownError/, 'A failed breakdown is stored as an error, not an empty list.');
assert.match(pageSource, /backgroundError|staleError/, 'A failed background refresh is surfaced.');
/* Decision first changed the presentation only: the page calls the same
   three vendor-turn endpoints it always did, each with its old payload. */
assert.equal([...new Set([...pageSource.matchAll(/salesApi\.(\w+)\(/g)].map((m) => m[1]))].sort().join(','),
    'vendorTurn,vendorTurnBreakdown,vendorTurnExportXlsx', 'The page calls exactly the three vendor-turn endpoints it always did.');
/* Batch 18: styles/vendor-turn.css and styles/theme.css were retired; the
   page's stylesheet is anvatrix/vendor-turn-bridge.css over anvatrix tokens. */
const cssSource = await source('web/src/anvatrix/vendor-turn-bridge.css');
assert.doesNotMatch(cssSource, /#[0-9a-fA-F]{3,8}\b|rgba?\(|linear-gradient|\d+px\b/, 'vendor-turn-bridge.css is tokenised: no hex, rgba, gradient or px literal.');
assert.doesNotMatch(cssSource, /Segoe UI|Courier|\.vtx-foot/, 'vendor-turn-bridge.css has no second font family and no dead rows-per-page footer.');
assert.match(cssSource, /\.vtx-catdot--gold-plain\s*\{\s*background:\s*var\(--chart-\d\)/, 'Category colours come from the theme chart tokens.');
assert.match(cssSource, /^\.page\.vtx\b/m, 'The page root owns its vertical rhythm (nothing else supplies it).');
/* U238: --space-2-5 joined the scale, so the guard checks the scale itself
   rather than banning one step: every --space-* the stylesheet reads must be
   defined in the token scale. */
const themeSource = await source('web/src/anvatrix/design/tokens.css');
const definedSpaces = new Set([...themeSource.matchAll(/^\s*(--space-[\w-]+)\s*:/gm)].map((m) => m[1]));
const usedSpaces = [...new Set([...cssSource.matchAll(/var\(\s*(--space-[\w-]+)/g)].map((m) => m[1]))];
assert.ok(usedSpaces.length > 0, 'vendor-turn.css reads the spacing scale.');
assert.deepEqual(usedSpaces.filter((token) => !definedSpaces.has(token)), [],
    'Only spacing tokens that exist in the tokens.css scale are referenced.');
assert.doesNotMatch(pageSource, /vtx-toolbar/, 'No dead styling hooks: every vtx- class the page passes is styled.');
/* Every vtx- class the page hands out has a rule (ids and the keyframe
   name are not classes). */
const pageClasses = [...new Set([...pageSource.matchAll(/(?<![\w-])vtx-[\w-]*\w/g)].map((m) => m[0]))]
    .filter((name) => !['vtx-how', 'vtx-scorecard', 'vtx-shimmer', 'vtx-age', 'vtx-catdot', 'vtx-chipdot', 'vtx-bucket'].includes(name));
assert.deepEqual(pageClasses.filter((name) => !cssSource.includes(`.${name}`)), [], 'Every vtx- class the page uses has a rule.');
check('static: shared controls only, the same three API calls, tokenised page + stylesheet, a real .page.vtx rhythm rule, no dead hooks, no toast on the list error');

/* ─── Synthetic API ────────────────────────────────────────────────── */
const user = { id: 999905, account_type: 'admin', role: 'super_admin', branch_ids: [], full_name: 'Vendor Turn QA' };
const REFRESHED = new Date().toISOString();
const SNAPSHOT = '2026-09-15';

let listMode = 'ok';        // ok | fail500
let breakdownMode = 'fail500';
const listReads = [];
const breakdownReads = [];

const ageBuckets = { piecesNormal: 40, piecesMonitor: 20, piecesPush: 10, piecesClearance: 6, piecesDead: 4 };

/* alpha: complete · beta: the API reported nothing for sell-through, turn,
 * rotation, stuck capital, window and lifetime revenue and dead % · gamma:
 * sold out, a real zero · delta: returns above sales, a real negative ·
 * epsilon: Dead (the Slow rule's dead-stock trigger), no stock value. */
const VENDORS = [
    {
        vendor: 'Synthetic vendor alpha', verdict: 'green', monthsRel: 24, firstArrival: '2024-09-01',
        received: 800, soldLifetime: 720, inStock: 80, sellThroughPct: 90, turnPctPerMonth: 3.75,
        avgRotationDays: 45, deadStockPct: 5, stuckPct: 10, avgAgeToday: 60,
        stockValue: 1250000, valueLifetime: 9000000, valueWindow: 450000, soldWindow: 12, ...ageBuckets,
    },
    {
        vendor: 'Synthetic vendor beta', verdict: 'amber', monthsRel: 12, firstArrival: null,
        received: 300, soldLifetime: 120, inStock: 180, sellThroughPct: null, turnPctPerMonth: null,
        avgRotationDays: null, deadStockPct: null, stuckPct: null, avgAgeToday: null,
        stockValue: null, valueLifetime: null, valueWindow: null, soldWindow: null, ...ageBuckets,
    },
    {
        vendor: 'Synthetic vendor gamma', verdict: 'red', monthsRel: 30, firstArrival: '2024-03-01',
        received: 500, soldLifetime: 500, inStock: 0, sellThroughPct: 100, turnPctPerMonth: 3.33,
        avgRotationDays: 300, deadStockPct: null, stuckPct: null, avgAgeToday: null,
        stockValue: 0, valueLifetime: 2000000, valueWindow: 0, soldWindow: 0,
        piecesNormal: 0, piecesMonitor: 0, piecesPush: 0, piecesClearance: 0, piecesDead: 0,
    },
    {
        vendor: 'Synthetic vendor delta', verdict: 'amber', monthsRel: 20, firstArrival: '2024-12-01',
        received: 400, soldLifetime: 200, inStock: 200, sellThroughPct: 50, turnPctPerMonth: 2.5,
        avgRotationDays: 120, deadStockPct: 10, stuckPct: 50, avgAgeToday: 150,
        stockValue: 640000, valueLifetime: -120000, valueWindow: -5000, soldWindow: -1, ...ageBuckets,
    },
    {
        vendor: 'Synthetic vendor epsilon', verdict: 'dead', monthsRel: 40, firstArrival: '2023-05-01',
        received: 300, soldLifetime: 90, inStock: 210, sellThroughPct: 30, turnPctPerMonth: 0.75,
        avgRotationDays: 200, deadStockPct: 40, stuckPct: 70, avgAgeToday: 320,
        stockValue: null, valueLifetime: 700000, valueWindow: 0, soldWindow: 0, ...ageBuckets,
    },
];
const PAGE_TWO = [{
    vendor: 'Synthetic vendor omega', verdict: 'amber', monthsRel: 8, firstArrival: '2026-01-01',
    received: 90, soldLifetime: 40, inStock: 50, sellThroughPct: 44.4, turnPctPerMonth: 5.55,
    avgRotationDays: 20, deadStockPct: 2, stuckPct: 55, avgAgeToday: 30,
    stockValue: 90000, valueLifetime: 400000, valueWindow: 0, soldWindow: 0, ...ageBuckets,
}];

/* The server's shape: the list summary follows the verdict filter (a
 * Dead-only request counts only Dead vendors), while summary.buckets are
 * computed without it and arrive identical in every response. The buckets
 * are disjoint (6 + 8 + 3 + 1 = 18); the All ₹ is the sum of the 16 vendors
 * whose stock value is known; OK is partial (7 of 8); Slow is a real ₹0;
 * Dead's one vendor reported no value, so its ₹ is null. */
const BUCKETS = {
    all: { count: 18, stuckRs: 1340000, stuckKnown: 16 },
    green: { count: 6, stuckRs: 1250000, stuckKnown: 6 },
    amber: { count: 8, stuckRs: 90000, stuckKnown: 7 },
    red: { count: 3, stuckRs: 0, stuckKnown: 3 },
    dead: { count: 1, stuckRs: null, stuckKnown: 0 },
};
/* Production-sized buckets (~350 vendors at the default threshold, over a
 * thousand at Min pieces 0; ₹ in crores): the narrowest tiles must still show
 * every count and ₹ figure on one line. Disjoint: 296 + 531 + 371 + 144. */
const LARGE_BUCKETS = {
    all: { count: 1342, stuckRs: 1234500000, stuckKnown: 1318 },
    green: { count: 296, stuckRs: 212300000, stuckKnown: 296 },
    amber: { count: 531, stuckRs: 568700000, stuckKnown: 520 },
    red: { count: 371, stuckRs: 453500000, stuckKnown: 358 },
    dead: { count: 144, stuckRs: null, stuckKnown: 0 },
};
let bucketSet = BUCKETS;
const SUMMARY_ALL = {
    vendorCount: 18, countGreen: 6, countAmber: 8, countRed: 3, countDead: 1,
    totalReceived: 1600, totalSold: 1340, totalInStock: 260, totalDead: 4,
    totalClearance: 6, totalRevenue: 11000000, revenueVendors: 17, totalStockValue: 1340000, stockValueVendors: 16,
    avgTurn: 3.4,
};
const COUNT_OF = { green: 'countGreen', amber: 'countAmber', red: 'countRed', dead: 'countDead' };
/* The server's knownTotal: a group with no vendor is a known ₹0, a group
 * where no vendor's value is known is null (never ₹0), otherwise the plain
 * sum of the known values. */
const knownTotal = (sum, known, count) => (count > 0 ? (known > 0 ? sum : null) : 0);
const summaryFor = (verdicts) => {
    if (!verdicts.length) return { ...SUMMARY_ALL, buckets: bucketSet };
    const picked = verdicts.map((v) => bucketSet[v]);
    const count = picked.reduce((sum, bucket) => sum + bucket.count, 0);
    const known = picked.reduce((sum, bucket) => sum + bucket.stuckKnown, 0);
    return {
        ...SUMMARY_ALL, vendorCount: count, buckets: bucketSet,
        ...Object.fromEntries(Object.entries(COUNT_OF).map(([v, field]) => [field, verdicts.includes(v) ? bucketSet[v].count : 0])),
        totalStockValue: knownTotal(picked.reduce((sum, bucket) => sum + (bucket.stuckRs ?? 0), 0), known, count),
        stockValueVendors: known,
    };
};
/* A Dead-only list answers slowly, so the fixture can look at the tiles
   while that bucket's own list is still loading. */
const DEAD_LIST_DELAY_MS = 1500;

const listBody = (url) => {
    const page = Number(url.searchParams.get('page')) || 1;
    const verdicts = (url.searchParams.get('verdicts') || '').split(',').filter(Boolean);
    const rows = page === 1 ? VENDORS : PAGE_TWO;
    const summary = summaryFor(verdicts);
    return {
        page, pages: 1, total: summary.vendorCount, perPage: 50,
        minPieces: Number(url.searchParams.get('minPieces')) || 50,
        verdicts,
        rows: verdicts.length ? rows.filter((row) => verdicts.includes(row.verdict)) : rows,
        summary,
        refreshedAt: REFRESHED,
        stockSnapshotDate: SNAPSHOT,
        weightAvailable: false,
        stockCoverage: {
            complete: false, coveredShowrooms: 5, eligibleShowrooms: 6,
            missingShowrooms: [{ code: 'N18' }],
        },
    };
};

const breakdownBody = () => ({
    categories: [
        {
            slug: 'gold-plain', weightAvailable: true, weightUnit: 'g',
            data: {
                verdict: 'green', turnPctPerMonth: 4.2, sellThroughPct: 88, avgRotationDays: 40,
                soldLifetime: 400, inStock: 50, valueWindow: 250000, wtInStock: 1200,
            },
        },
        { slug: 'diamond-jewellery', weightAvailable: false, weightUnit: null, data: null },
        { slug: 'pjws', weightAvailable: false, weightUnit: null, data: null },
        { slug: 'others', weightAvailable: false, weightUnit: null, data: null },
    ],
});

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    await fs.mkdir(output, { recursive: true });
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    /* Batch 18 sizes controls to the 44px touch target under
       (pointer: coarse), so the phone target checks run in a touch context. */
    const touchContext = await browser.newContext({
        reducedMotion: 'reduce', hasTouch: true, isMobile: true, viewport: { width: 360, height: 1000 },
    });
    for (const ctx of [context, touchContext]) await ctx.addInitScript((qaUser) => {
        if (location.pathname === '/login') return;
        localStorage.setItem('sunaar.token', 'isolated-vendor-turn-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(qaUser));
    }, user);
    for (const ctx of [context, touchContext]) await ctx.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) {
            return url.origin === new URL(base).origin ? route.continue() : route.abort();
        }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        if (url.pathname === '/api/sales/vendor-turn') {
            listReads.push(url.search);
            report.requests.push({
                path: url.pathname,
                minPieces: url.searchParams.get('minPieces'),
                verdicts: url.searchParams.get('verdicts'),
                sortBy: url.searchParams.get('sortBy'),
            });
            if (listMode === 'fail500') return route.fulfill({ status: 500, json: { message: 'Vendor turn is unavailable right now.' } });
            if (url.searchParams.get('verdicts') === 'dead') await new Promise((resolve) => setTimeout(resolve, DEAD_LIST_DELAY_MS));
            return route.fulfill({ json: listBody(url) });
        }
        if (url.pathname === '/api/sales/vendor-turn/breakdown') {
            breakdownReads.push(url.search);
            if (breakdownMode === 'fail500') return route.fulfill({ status: 500, json: { message: 'Breakdown service is unavailable.' } });
            return route.fulfill({ json: breakdownBody() });
        }
        return route.fulfill({ json: { rows: [], total: 0, pages: 0, page: 1, perPage: 50 } });
    });

    const freshPage = async (viewport = { width: 1440, height: 1000 }) => {
        if (page) await page.close();
        page = await context.newPage();
        page.setDefaultTimeout(30000);
        await page.setViewportSize(viewport);
        page.on('pageerror', (error) => report.errors.push(error.message));
        page.on('console', (message) => {
            if (message.type() === 'error' && /same key|unique.*key/i.test(message.text())) report.errors.push(message.text());
        });
    };
    const open = async () => page.goto(`${base}/sales/vendor-turn`, { waitUntil: 'domcontentloaded' });
    const vtx = () => page.locator('.vtx');
    const toasts = () => page.locator('.t-toast').count();
    const rowsLoaded = () => vtx().getByText('Synthetic vendor alpha', { exact: true }).first().waitFor();
    /* The list is an anvatrix RecordList. Each vendor is a card whose head is
     * the disclosure button (aria-expanded + aria-controls → the card body
     * with the detail panel); the head carries the vendor's row figures. */
    const vendorCard = (vendor) => vtx().locator('.ax-list-card').filter({
        has: page.locator('.ax-list-title').getByText(vendor, { exact: true }),
    });
    const detailsButton = (vendor) => vendorCard(vendor).locator('button.ax-list-head');
    const detailPanel = async (vendor) => page.locator(`[id="${await detailsButton(vendor).getAttribute('aria-controls')}"]`);
    const figure = (vendor, kind) => vendorCard(vendor).locator(`.vtx-fig--${kind}`);
    const figureValue = async (vendor, kind) => (await figure(vendor, kind).locator('.vtx-fig__v, .vtx-turn__v').first().innerText()).trim();
    /* The four verdict buckets on top. */
    const bucketGroup = () => vtx().getByRole('group', { name: 'Show vendors by verdict' });
    const bucket = (label) => bucketGroup().locator('button.vtx-bucket').filter({
        has: page.locator('.ax-stat-eyebrow').getByText(label, { exact: true }),
    });
    /* Eyebrow, figure and caption as written (the eyebrow is upper-cased by
       CSS, so innerText would not read as the page's own words). */
    const bucketText = (label) => bucket(label).evaluate((node) => [...node.querySelectorAll('.ax-stat-eyebrow, .ax-stat-value, .ax-stat-foot')]
        .map((part) => part.textContent.replace(/\s+/g, ' ').trim()).join(' '));

    /* CLEANUP-R1-G2-FU8: the four category colours, as the BROWSER resolves
       them. The only computed category assertion anywhere was one Main-Dashboard
       mix bar, at one width, in the light theme. These dots are the densest use
       of the four tokens, so they are measured here at 360 and 1440 in BOTH
       themes: each dot's painted background must equal the token's own resolved
       value, taken from document.documentElement at that moment. The contrast
       of each dot against the surface behind it is recorded as a number, so the
       owner's sign-off on the plain category tile (D-Main-Dashboard-desktop-1-1)
       has figures to look at; this run decides nothing about that. */
    /* Batch 18: the dots read the anvatrix chart tokens (vendor-turn-bridge.css),
       which live on .ax-root, not :root — so the declared value is resolved
       from a probe placed beside the dot, and the theme is switched on .ax-root. */
    const CATEGORY_DOTS = [
        ['gold-plain', '--chart-4'],
        ['diamond-jewellery', '--chart-3'],
        ['pjws', '--chart-2'],
        ['others', '--chart-5'],
    ];
    const measureCategoryDots = (pairs) => page.evaluate((entries) => {
        const rgb = (value, host) => {
            const probe = document.createElement('span');
            probe.style.color = value;
            (host || document.body).appendChild(probe);
            const resolved = getComputedStyle(probe).color;
            probe.remove();
            return resolved;
        };
        const channels = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        const relative = (value) => {
            const [r, g, b] = channels(value).map((channel) => {
                const c = channel / 255;
                return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a, b) => {
            const [hi, lo] = [relative(a), relative(b)].sort((x, y) => y - x);
            return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
        };
        const theme = document.querySelector('.ax-root')?.dataset.theme || 'light';
        return entries.map(([slug, token]) => {
            const dot = document.querySelector(`.vtx-catdot--${slug}`);
            const surface = dot?.closest('.ax-list-card, .ax-section, .page') || document.body;
            const painted = dot ? getComputedStyle(dot).backgroundColor : null;
            const behind = getComputedStyle(surface).backgroundColor;
            const declared = rgb(`var(${token})`, dot?.parentElement);
            return {
                slug, token, theme, painted, declared,
                behind, contrast: painted && behind ? ratio(painted, behind) : null,
            };
        });
    }, pairs);
    report.categoryColours = [];

    /* Layout facts at one width: bucket columns and rows, whether a vendor's
       figures share the name's line, and whether the column head shows. */
    const layoutAt = (target) => target.evaluate(() => {
        const tiles = [...document.querySelectorAll('.vtx .vtx-buckets > .vtx-bucket')];
        const boxes = tiles.map((node) => node.getBoundingClientRect());
        const distinct = (values) => [...new Set(values.map((v) => Math.round(v)))].length;
        const spreadOf = (values) => Math.max(...values) - Math.min(...values);
        const all = tiles.findIndex((node) => node.classList.contains('vtx-bucket--all'));
        const verdictBoxes = boxes.filter((_, index) => index !== all);
        /* Rows of tiles, top to bottom: each row must fill the strip edge to
           edge (no ragged gap) and every tile in the strip has one height. */
        const strip = document.querySelector('.vtx .vtx-buckets').getBoundingClientRect();
        const rowTops = [...new Set(boxes.map((box) => Math.round(box.top)))];
        const rowsFilled = rowTops.every((top) => {
            const row = boxes.filter((box) => Math.round(box.top) === top);
            return Math.abs(Math.min(...row.map((box) => box.left)) - strip.left) <= 1
                && Math.abs(Math.max(...row.map((box) => box.right)) - strip.right) <= 1;
        });
        const card = [...document.querySelectorAll('.vtx .ax-list-card')]
            .find((node) => node.querySelector('.ax-list-title')?.textContent === 'Synthetic vendor alpha');
        const title = card.querySelector('.ax-list-title').getBoundingClientRect();
        const figs = card.querySelector('.vtx-figs').getBoundingClientRect();
        const head = document.querySelector('.vtx .vtx-colhead');
        /* The eyebrow, the count and the ₹ figure each stay on one line in
           every tile (only the "for n of m vendors" note may wrap), and in
           each row of tiles the ₹ lines share one top edge. An inline span
           has one client rect per line; a block's height is its lines. */
        const linesOf = (node) => {
            if (!node) return 0;
            const style = getComputedStyle(node);
            if (style.display === 'inline') return node.getClientRects().length;
            return Math.round(node.getBoundingClientRect().height / parseFloat(style.lineHeight));
        };
        const wrapped = tiles.flatMap((tile) => [
            ['eyebrow', tile.querySelector('.ax-stat-eyebrow')],
            ['count', tile.querySelector('.ax-stat-value')],
            ['₹', tile.querySelector('.vtx-bucket__stuck')],
        ].filter(([, node]) => node && linesOf(node) !== 1)
            .map(([part, node]) => `${tile.className.match(/vtx-bucket--\w+/)?.[0]} ${part} "${node.textContent.trim()}" (${linesOf(node)} lines)`));
        const stuckTopSpread = Math.max(0, ...rowTops.map((top) => {
            const tops = tiles.filter((tile) => Math.round(tile.getBoundingClientRect().top) === top)
                .map((tile) => tile.querySelector('.vtx-bucket__stuck')?.getBoundingClientRect().top)
                .filter((value) => value !== undefined);
            return tops.length > 1 ? Math.max(...tops) - Math.min(...tops) : 0;
        }));
        /* Every tile shows its whole count and ₹ line: nothing cut off by
           an ellipsis or spilling past the tile's edge. */
        const clipped = tiles.flatMap((tile) => {
            const edge = tile.getBoundingClientRect();
            return [...tile.querySelectorAll('.ax-stat-value, .ax-stat-foot > span, .vtx-bucket__stuck, .vtx-bucket__cover')]
                .filter((node) => node.scrollWidth > node.clientWidth + 1
                    || node.getBoundingClientRect().right > edge.right + 1)
                .map((node) => node.textContent.trim());
        });
        return {
            clipped,
            wrapped,
            stuckTopSpread,
            bucketCount: tiles.length,
            bucketColumns: distinct(boxes.map((box) => box.left)),
            bucketRows: distinct(boxes.map((box) => box.top)),
            bucketHeightSpread: spreadOf(boxes.map((box) => box.height)),
            verdictWidthSpread: spreadOf(verdictBoxes.map((box) => box.width)),
            allWidth: boxes[all]?.width ?? null,
            verdictWidth: verdictBoxes[0]?.width ?? null,
            allFirst: all === 0 && boxes.every((box) => box.top >= boxes[0].top - 1),
            rowsFilled,
            figuresBelowName: figs.top >= title.bottom - 1,
            columnHead: Boolean(head && head.getBoundingClientRect().height > 0),
        };
    });
    /* The owner's rule: equal tiles, no ragged gap. Desktop: one row of five
       tiles of one size. Phone: All across the top, the four verdicts two by
       two, every row edge to edge and every tile one height. */
    const assertBucketLayout = (layout, where) => {
        assert.equal(layout.bucketCount, 5, `${where}: five buckets`);
        assert.deepEqual(layout.clipped, [], `${where}: no tile cuts off its count or ₹ line`);
        assert.deepEqual(layout.wrapped, [], `${where}: every tile's eyebrow, count and ₹ figure stay on one line`);
        assert.ok(layout.stuckTopSpread <= 1, `${where}: the ₹ lines in a row of tiles share one top edge: ${JSON.stringify(layout)}`);
        assert.ok(layout.bucketHeightSpread <= 1, `${where}: every tile has one height: ${JSON.stringify(layout)}`);
        assert.ok(layout.verdictWidthSpread <= 1, `${where}: the four verdict tiles have one width: ${JSON.stringify(layout)}`);
        assert.ok(layout.rowsFilled, `${where}: every row of tiles runs edge to edge (no ragged gap): ${JSON.stringify(layout)}`);
        assert.ok(layout.allFirst, `${where}: All comes first`);
    };

    /* The filter bar's controls as drawn: every visible control (search box,
       date boxes, min pieces, verdict, category, measure by) with its label,
       top edge, left edge, width and height. */
    const FILTER_LABELS = ['Search', 'From', 'To', 'Min pieces', 'Verdict', 'Category'];
    const barGeometry = (target) => target.evaluate(() => {
        const bar = document.querySelector('.vtx .vtx-filters');
        const shown = (node) => node.getClientRects().length > 0;
        const controls = [...bar.querySelectorAll('.ax-search input, .ax-field-input, .ax-ms-control')]
            .filter(shown)
            .map((node) => {
                const box = node.getBoundingClientRect();
                return {
                    label: node.closest('.ax-field')?.querySelector('.ax-field-label')?.textContent.trim() || null,
                    y: box.top, x: box.left, w: box.width, h: box.height,
                };
            });
        const labels = [...bar.querySelectorAll('.ax-field-label')].filter(shown).map((node) => node.textContent.trim());
        return { controls, labels };
    });
    const spread = (values) => Math.max(...values) - Math.min(...values);
    /* Same height everywhere; same top edge on every row the bar draws. */
    const assertBarAligned = (geometry, where, { oneRow = false, stacked = false } = {}) => {
        const { controls } = geometry;
        assert.ok(controls.length >= 6, `${where}: the bar shows its controls: ${JSON.stringify(controls)}`);
        assert.ok(controls.every((c) => c.label), `${where}: every control has a visible label: ${JSON.stringify(controls)}`);
        assert.ok(spread(controls.map((c) => c.h)) <= 1, `${where}: every control has the same height: ${JSON.stringify(controls.map((c) => [c.label, c.h]))}`);
        if (oneRow) assert.ok(spread(controls.map((c) => c.y)) <= 1, `${where}: every control has the same top edge: ${JSON.stringify(controls.map((c) => [c.label, c.y]))}`);
        const rows = [];
        for (const c of controls) {
            const row = rows.find((r) => Math.abs(r[0].y - c.y) <= 1);
            if (row) row.push(c); else rows.push([c]);
        }
        if (stacked) {
            assert.equal(rows.length, controls.length, `${where}: one field per row: ${JSON.stringify(controls.map((c) => [c.label, c.y]))}`);
            assert.ok(spread(controls.map((c) => c.x)) <= 1 && spread(controls.map((c) => c.w)) <= 1,
                `${where}: every field is full width: ${JSON.stringify(controls.map((c) => [c.label, c.x, c.w]))}`);
        }
        return rows.length;
    };

    /* ─── 1. Responsive sweep: filter bar, targets, no overflow, layout ── */
    await freshPage();
    breakdownMode = 'fail500';
    report.layout = [];
    for (const width of widths) {
        await page.setViewportSize({ width, height: 1000 });
        await open();
        await rowsLoaded();
        await page.evaluate(() => document.fonts.ready);
        assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
            `No horizontal overflow at ${width}`,
        );
        /* Decision first: four across on a wide screen, 2×2 on a phone; a
           vendor's figures stack under its name until the list is wide
           enough for one line under a column head. */
        const layout = await layoutAt(page);
        report.layout.push({ width, ...layout });
        /* Evidence for the owner's eye: the page as drawn at three widths. */
        if ([360, 1024, 1440].includes(width)) {
            await page.screenshot({ path: path.join(output, `vendor-turn-${width}.png`), fullPage: true });
        }
        assertBucketLayout(layout, `${width}`);
        if (width < 768) {
            assert.deepEqual([layout.bucketColumns, layout.bucketRows], [2, 3], `All across the top, then two by two at ${width}`);
            assert.ok(layout.allWidth > layout.verdictWidth * 1.9, `All spans both columns at ${width}: ${JSON.stringify(layout)}`);
            assert.equal(layout.figuresBelowName, true, `A vendor's figures stack under its name at ${width}`);
            assert.equal(layout.columnHead, false, `No column head at ${width}`);
        } else if (width < 1024) {
            /* Tablet: five across is too narrow for a production count on
               one line (see 1b), so All runs across the top and the four
               verdicts share the row below. */
            assert.deepEqual([layout.bucketColumns, layout.bucketRows], [4, 2], `All across the top, then the four verdicts in one row at ${width}`);
            assert.ok(layout.allWidth > layout.verdictWidth * 3.5, `All spans the row at ${width}: ${JSON.stringify(layout)}`);
        } else {
            assert.deepEqual([layout.bucketColumns, layout.bucketRows], [5, 1], `The buckets are one row of five at ${width}`);
            assert.ok(Math.abs(layout.allWidth - layout.verdictWidth) <= 1, `All is the same size as the others at ${width}`);
        }
        if (width >= 1280) {
            assert.equal(layout.figuresBelowName, false, `One line per vendor at ${width}`);
            assert.equal(layout.columnHead, true, `The column head shows at ${width}`);
        }
        /* The filter bar: labelled fields, one height, one top edge per row.
           From 1024 it is one row; a phone folds all but the search behind a
           Filters button and then stacks one field per row, full width. */
        const compact = width < 600;
        const toggle = vtx().locator('.vtx-filtertoggle').getByRole('button', { name: /^Filters/ });
        assert.equal(await toggle.isVisible(), compact, `Filters button visibility at ${width}`);
        if (!compact) {
            const geometry = await barGeometry(page);
            assert.deepEqual(geometry.labels, FILTER_LABELS, `Every field is labelled at ${width}`);
            const rows = assertBarAligned(geometry, `${width}`, { oneRow: width >= 1024 });
            /* Between the phone and the one-row bar the controls fold into
               three rows — Search; From, To, Min pieces; Verdict, Category —
               so a control that slips off its row's top edge shows up here
               as a fourth row. */
            if (width < 1024) assert.equal(rows, 3, `${width}: the bar is three rows, each on one top edge: ${JSON.stringify(geometry.controls.map((c) => [c.label, c.y]))}`);
            report.filterBar = [...(report.filterBar || []), { width, rows, controls: geometry.controls }];
        } else {
            const folded = await barGeometry(page);
            assert.deepEqual(folded.labels, ['Search'], `Only the search shows before Filters opens at ${width}`);
            await toggle.click();
            assert.equal(await toggle.getAttribute('aria-expanded'), 'true', `Filters opens at ${width}`);
            const geometry = await barGeometry(page);
            assert.deepEqual(geometry.labels, FILTER_LABELS, `Every field is labelled at ${width}`);
            assertBarAligned(geometry, `${width}`, { stacked: true });
            report.filterBar = [...(report.filterBar || []), { width, rows: geometry.controls.length, controls: geometry.controls }];
            assert.ok(
                await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
                `No horizontal overflow with the filters open at ${width}`,
            );
            await toggle.click();
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false', `Filters folds again at ${width}`);
            /* A phone is a touch device: the targets are checked on a touch
               page (pointer: coarse), where the design applies 44px. */
            const phone = await touchContext.newPage();
            phone.setDefaultTimeout(30000);
            phone.on('pageerror', (error) => report.errors.push(`${width} touch: ${error.message}`));
            try {
                await phone.setViewportSize({ width, height: 1000 });
                await phone.goto(`${base}/sales/vendor-turn`, { waitUntil: 'domcontentloaded' });
                await phone.locator('.vtx').getByText('Synthetic vendor alpha', { exact: true }).first().waitFor();
                assert.ok(await phone.evaluate(() => matchMedia('(pointer: coarse)').matches), `${width}: the touch page reports pointer: coarse`);
                const touchLayout = await layoutAt(phone);
                assertBucketLayout(touchLayout, `${width} touch`);
                assert.deepEqual([touchLayout.bucketColumns, touchLayout.bucketRows], [2, 3], `${width} touch: All across the top, then two by two`);
                assert.equal(touchLayout.figuresBelowName, true, `${width} touch: a vendor's figures stack under its name`);
                /* Owner decision 25-Sep-2026: no bucket, figure or field label wraps on a phone. */
                await assertOneLineLabels(phone, `vendor turn ${width} touch`, { extra: ['.vtx-fig__k', '.vtx-bucket__label'] });
                const phoneToggle = phone.locator('.vtx .vtx-filtertoggle').getByRole('button', { name: /^Filters/ });
                await phoneToggle.focus();
                await phone.keyboard.press('Enter');
                await phone.waitForFunction((node) => node.getAttribute('aria-expanded') === 'true', await phoneToggle.elementHandle());
                assert.ok(await phoneToggle.evaluate((node) => node === document.activeElement), `${width} touch: focus stays on the Filters button`);
                const touchBar = await barGeometry(phone);
                assertBarAligned(touchBar, `${width} touch`, { stacked: true });
                assert.ok(touchBar.controls.every((c) => c.h >= 43.5), `${width} touch: every filter control is a 44px target: ${JSON.stringify(touchBar.controls.map((c) => [c.label, c.h]))}`);
                /* Every visible control is a real touch target. */
                for (const control of await phone.locator('.vtx').locator('button:visible').all()) {
                    const box = await control.boundingBox();
                    if (!box) continue;
                    assert.ok(box.height >= 43.5, `${width}: ${(await control.innerText()).trim() || await control.getAttribute('aria-label')} is ${box.height}px tall`);
                }
                assert.ok(
                    await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
                    `${width} touch: no horizontal overflow with the filters open`,
                );
            } finally {
                await phone.close();
            }
        }
        if ([360, 1440].includes(width)) {
            /* The dots live in the per-vendor category breakdown, so open one
               vendor with a breakdown that loads. */
            breakdownMode = 'ok';
            await detailsButton('Synthetic vendor alpha').click();
            await vendorCard('Synthetic vendor alpha').locator('.vtx-catdot--others').waitFor();
            assert.ok(
                await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
                `No horizontal overflow with a vendor's detail open at ${width}`,
            );
            const originalTheme = await page.evaluate(() => document.querySelector('.ax-root')?.getAttribute('data-theme'));
            for (const theme of ['light', 'dark']) {
                await page.evaluate((mode) => { document.querySelector('.ax-root').dataset.theme = mode; }, theme);
                const measured = await measureCategoryDots(CATEGORY_DOTS);
                for (const dot of measured) {
                    assert.ok(dot.painted, `${width}/${theme}: .vtx-catdot--${dot.slug} renders`);
                    assert.equal(dot.painted, dot.declared,
                        `${width}/${theme}: .vtx-catdot--${dot.slug} paints var(${dot.token}) (${dot.painted} vs ${dot.declared})`);
                    assert.equal(dot.theme, theme, 'the measurement was taken in the theme it claims');
                }
                report.categoryColours.push({ width, theme, dots: measured });
            }
            await page.evaluate((mode) => {
                const root = document.querySelector('.ax-root');
                if (mode) root.setAttribute('data-theme', mode); else root.removeAttribute('data-theme');
            }, originalTheme);
            await detailsButton('Synthetic vendor alpha').click();
            breakdownMode = 'fail500';
        }
        report.viewports.push({ width, compact });
    }
    check(`filter bar: every field labelled, one control height, one top edge per row (one row from 1024), one field per row behind a Filters button on a phone; >=44px targets on a touch page; no horizontal overflow at ${widths.join('/')}`);
    check('buckets: one row of five equal tiles from 1024; on a tablet All across the top and the four verdicts in one row; on a phone (mouse and touch) All across the top and the four verdicts two by two; every tile one height, every row edge to edge, and in each tile the eyebrow, count and ₹ figure on one line; vendor rows stack on a phone and run one line per vendor under a column head from 1280');
    check('the four category dots paint their theme tokens at 360 and 1440 in both themes; their contrast against the surface is recorded');

    /* ─── 1b. Production-sized buckets at the narrowest tiles ───────────
     * Four-digit counts and ₹ in crores: every count and ₹ figure still on
     * one line, nothing clipped, the tiles one size and the ₹ lines of a row
     * on one top edge. */
    bucketSet = LARGE_BUCKETS;
    report.largeLayout = [];
    try {
        /* 905 is the narrowest desktop main area (the nav rail appears) and
           1240 the first width with the full nav. */
        for (const width of [360, 768, 905, 1024, 1240]) {
            await page.setViewportSize({ width, height: 1000 });
            await open();
            await rowsLoaded();
            await page.waitForFunction(() => /1,342/.test(document.querySelector('.vtx .vtx-bucket--all .ax-stat-value')?.textContent || ''));
            await page.evaluate(() => document.fonts.ready);
            const layout = await layoutAt(page);
            report.largeLayout.push({ width, ...layout });
            if (width === 768) await page.screenshot({ path: path.join(output, 'vendor-turn-768-large.png'), fullPage: false });
            assertBucketLayout(layout, `${width} production-sized`);
        }
    } finally {
        bucketSet = BUCKETS;
    }
    check('production-sized buckets (1,342 vendors, ₹ in crores): every count and ₹ figure on one line and unclipped at 360/768/905/1024/1240, the ₹ lines of a row on one top edge');

    /* ─── 2. Shared controls and honest figures (desktop) ───────────── */
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open();
    await rowsLoaded();
    assert.equal(await page.locator('select').count(), 0, 'No raw <select> anywhere on the page.');
    assert.equal(await page.locator('button[role="row"]').count(), 0, 'No button carries role=row.');
    /* Batch 18: the window dates are the shared anvatrix DateFields and the
       list is one anvatrix RecordList with the shared Pager under it. */
    assert.equal(await vtx().locator('.vtx-filters').getByRole('textbox', { name: /^Window (from|to)$/ }).count(), 2, 'Both window dates are shared date fields.');
    assert.match(await vtx().locator('.vtx-filterbar__hint').innerText(), /From and To change only the Window ₹ figures/, 'The hints sit in one line under the bar.');
    assert.equal((await vtx().locator('.vtx-filters').getByRole('combobox', { name: 'Category' }).innerText()).trim(), 'All categories', 'The category field says what "All" means.');
    assert.equal(await vtx().locator('#vtx-scorecard .ax-list').count(), 1, 'The vendor list is one shared record list.');
    assert.equal(await vtx().locator('#vtx-scorecard nav.ax-pager').count(), 1, 'The fixed-50 pager belongs to the vendor list.');
    assert.equal((await vtx().locator('#vtx-scorecard .ax-pager-stats b').nth(1).innerText()).trim(), '18', 'The pager counts every vendor the server reported.');

    /* Page rhythm: .page.vtx is the only rule that spaces the root children
     * apart, so measure the real gaps between every pair of consecutive
     * visible root children rather than trusting the class list. */
    const rootGaps = await page.evaluate(() => {
        const kids = [...document.querySelector('.vtx').children]
            .map((node) => ({ name: String(node.className || node.tagName).split(' ')[0] || 'div', box: node.getBoundingClientRect() }))
            .filter((entry) => entry.box.height > 0);
        return kids.slice(1).map((entry, index) => ({
            between: `${kids[index].name} → ${entry.name}`,
            gap: Math.round(entry.box.top - kids[index].box.bottom),
        }));
    });
    report.rhythm = rootGaps;
    assert.ok(rootGaps.length >= 3, `The page root has its header, notices, buckets, filter bar and list: ${JSON.stringify(rootGaps)}`);
    for (const { between, gap } of rootGaps) {
        assert.ok(gap >= 8, `Page rhythm ${between} is ${gap}px — the .page.vtx root gap is missing.`);
    }

    /* One row per vendor: the head carries the figures; the collapsed body
       (the secondary figures) stays in the document, so it is read without
       opening every row. */
    const betaRow = await detailsButton('Synthetic vendor beta').innerText();
    assert.doesNotMatch(betaRow, /0\.0%|₹0/, `A vendor with unreported figures never reads as 0: ${betaRow}`);
    for (const kind of ['turn', 'stuck', 'sell', 'rot']) {
        assert.equal(await figureValue('Synthetic vendor beta', kind), 'Not reported', `beta's ${kind} reads "Not reported"`);
    }
    assert.equal(await figure('Synthetic vendor beta', 'turn').locator('.vtx-turnbar').count(), 0, 'An unreported turn has no bar at all, not an empty one.');
    const betaDetail = await vendorCard('Synthetic vendor beta').locator('.vtx-detail__grid').textContent();
    assert.match(betaDetail, /Window ₹\s*Not reported/, `An unreported window figure reads "Not reported": ${betaDetail}`);
    assert.match(betaDetail, /Lifetime revenue\s*Not reported/, `An unreported lifetime figure reads "Not reported": ${betaDetail}`);
    assert.doesNotMatch(betaDetail, /0\.0%|₹0/, `The beta detail never turns missing into 0: ${betaDetail}`);
    /* Reported figures render their measured values; the turn bar is labelled. */
    assert.equal(await figureValue('Synthetic vendor alpha', 'sell'), '90.0%', 'A reported sell-through still renders its measured value.');
    assert.equal(await figureValue('Synthetic vendor alpha', 'turn'), '3.75%/mo', 'The turn bar is labelled with the real value.');
    assert.equal(await figureValue('Synthetic vendor alpha', 'stuck'), '₹12.5 L', 'The stuck capital renders in lakh.');
    assert.equal(await figureValue('Synthetic vendor alpha', 'rot'), '45 d', 'Rotation renders in days.');
    assert.equal((await figure('Synthetic vendor alpha', 'verdict').locator('.vtx-verdict').innerText()).trim().toLowerCase(), 'fast', 'The verdict pill names the verdict.');
    /* The bar is relative to the best vendor on screen (alpha, 3.75). */
    const barWidths = {};
    for (const vendor of ['alpha', 'gamma', 'delta']) {
        barWidths[vendor] = await figure(`Synthetic vendor ${vendor}`, 'turn').locator('.vtx-turnbar__fill').evaluate((node) => node.style.width);
    }
    assert.deepEqual(barWidths, { alpha: '100%', gamma: '88.8%', delta: '66.7%' }, 'Turn bars run from the fastest vendor on the page.');
    /* A measured zero stays zero; a net-negative figure stays negative. */
    assert.equal(await figureValue('Synthetic vendor gamma', 'stuck'), '₹0', 'A measured zero still renders ₹0.');
    const gammaDetail = await vendorCard('Synthetic vendor gamma').locator('.vtx-detail__grid').textContent();
    assert.match(gammaDetail, /Window ₹\s*₹0\s*no sales in window/i, `A reported zero window reads as no sales, not missing: ${gammaDetail}`);
    const deltaDetail = await vendorCard('Synthetic vendor delta').locator('.vtx-detail__grid').textContent();
    assert.match(deltaDetail, /Lifetime revenue\s*₹-1\.2 L/, `Returns above sales keep their sign (it used to print ₹0): ${deltaDetail}`);
    assert.match(deltaDetail, /Window ₹\s*₹-5k net of returns/, `A negative window keeps its sign: ${deltaDetail}`);
    await vtx().getByText(/updated /).first().waitFor();
    assert.equal(await vtx().getByText(/^live /).count(), 0, 'The freshness line says "updated", not "live …".');
    assert.match(await vtx().locator('.vtx-context').innerText(), /Sales live · updated [\s\S]*Stock: nightly snapshot 15-Sep-2026/, 'The freshness line names live sales and the nightly stock snapshot.');
    await vtx().getByText('Stock snapshot is incomplete.', { exact: false }).waitFor();
    /* VT-01 (restored 25-Sep-2026): the old KPI row's network totals for the vendors in view - received, sold,
       in stock, dead (365+) and clearance (270-364) pieces and the average turn - straight from summary.*. */
    const totalsLine = () => vtx().locator('[data-vtx-totals]');
    const TOTALS_18 = 'Totals for the 18 vendors in view: 1,600 pcs received · 1,340 pcs sold lifetime · 260 pcs in stock today · '
        + '4 pcs dead (365+ days) · 6 pcs in clearance (270–364 days) · 3.40%/mo avg turn (vendors with 100+ pcs)';
    assert.equal((await totalsLine().innerText()).replace(/\s+/g, ' ').trim(), TOTALS_18, 'The totals for the vendors in view are back.');
    assert.equal(await toasts(), 0, 'Nothing is toasted on a successful load.');
    check('shared controls, one record list, attached pager, one row per vendor (turn bar relative to the best, ₹ stuck, sell-through, rotation, verdict), "Not reported" for unreported figures, measured zeros and negatives kept, "updated" freshness line');

    /* ─── 2a. Verdict buckets (decision first; owner, 24-Sep-2026) ─────
     * Five disjoint buckets, each with its vendor count AND ₹ stuck at once,
     * from the server's summary.buckets (no "select for ₹" step). A partial
     * ₹ total names its coverage, an unknown one reads "Not reported", a real
     * ₹0 stays ₹0. Selecting a bucket filters the list and never changes a
     * tile — not even while that bucket's list is loading. */
    const BUCKET_TEXT = {
        'All vendors': 'All vendors 18 vendors ₹13.4 L stuck for 16 of 18 vendors',
        Fast: 'Fast 6 vendors ₹12.5 L stuck',
        OK: 'OK 8 vendors ₹90k stuck for 7 of 8 vendors',
        Slow: 'Slow 3 vendors ₹0 stuck',
        Dead: 'Dead 1 vendor ₹ Not reported',
    };
    const assertTiles = async (why) => {
        for (const [label, text] of Object.entries(BUCKET_TEXT)) {
            assert.equal(await bucketText(label), text, `${label} ${why}`);
        }
    };
    assert.equal(await bucketGroup().locator('button.vtx-bucket').count(), 5, 'Five buckets: All, Fast, OK, Slow, Dead.');
    await assertTiles('shows its count and ₹ stuck at once');
    assert.equal(await bucketGroup().getByText(/Select for/).count(), 0, 'No bucket asks to be selected before it shows its ₹.');
    assert.ok(await bucket('Dead').locator('.vtx-bucket__stuck.is-missing').isVisible(), 'An unknown ₹ reads as a note, not a figure.');
    assert.equal(await bucket('All vendors').getAttribute('aria-pressed'), 'true', 'All is pressed while no verdict is picked.');

    /* Dead: its own list answers slowly; the tiles hold still meanwhile. */
    const askedDead = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/sales/vendor-turn'
        && new URL(request.url()).searchParams.get('verdicts') === 'dead');
    await bucket('Dead').click();
    await askedDead;
    assert.equal(await bucket('Dead').getAttribute('aria-pressed'), 'true', 'Dead is pressed at once.');
    await assertTiles('holds still while the Dead list loads');
    assert.equal(await vtx().locator('#vtx-scorecard .ax-list-card').count(), 0, 'The tiles were read while the Dead list was still loading.');
    /* VT-01: the totals follow the list, so while the Dead list loads there is no totals line - never a stale or 0 one. */
    assert.equal(await totalsLine().count(), 0, 'No totals line while the Dead list is loading.');
    await vtx().getByText('Synthetic vendor alpha', { exact: true }).waitFor({ state: 'detached' });
    await vendorCard('Synthetic vendor epsilon').waitFor();
    assert.equal(await vtx().locator('#vtx-scorecard .ax-list-card').count(), 1, 'Dead shows only the Dead vendors.');
    await totalsLine().filter({ hasText: /^Totals for the 1 vendor in view: / }).waitFor();
    assert.equal((await figure('Synthetic vendor epsilon', 'verdict').locator('.vtx-verdict').innerText()).trim().toLowerCase(), 'dead', 'The pill reads Dead.');
    assert.ok(await figure('Synthetic vendor epsilon', 'verdict').locator('.ax-badge-neutral').count(), 'The Dead pill wears the Dead (365d+) ink, not Slow\'s.');
    assert.equal(await figureValue('Synthetic vendor epsilon', 'stuck'), 'Not reported', 'An unreported ₹ stuck reads "Not reported" on the row.');
    assert.equal(await bucket('All vendors').getAttribute('aria-pressed'), 'false', 'All is no longer pressed.');
    await assertTiles('does not change when Dead is selected');
    await vtx().locator('.vtx-context').getByRole('button', { name: 'Remove filter Verdict: Dead' }).waitFor();

    /* Slow holds only the other Slow vendors now. */
    const askedSlow = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/sales/vendor-turn'
        && new URL(request.url()).searchParams.get('verdicts') === 'red');
    await bucket('Slow').click();
    await askedSlow;
    await vtx().getByText('Synthetic vendor epsilon', { exact: true }).waitFor({ state: 'detached' });
    await vendorCard('Synthetic vendor gamma').waitFor();
    assert.equal(await vtx().locator('#vtx-scorecard .ax-list-card').count(), 1, 'Slow shows only the Slow vendors, not the Dead one.');
    assert.equal(await bucket('Slow').getAttribute('aria-pressed'), 'true', 'Slow is pressed.');
    assert.equal(await bucket('Dead').getAttribute('aria-pressed'), 'false', 'Dead is released.');
    await assertTiles('does not change when Slow is selected');
    await vtx().locator('.vtx-context').getByRole('button', { name: 'Remove filter Verdict: Slow' }).waitFor();
    /* Clicking it again clears it. */
    await bucket('Slow').click();
    await rowsLoaded();
    assert.equal(await bucket('All vendors').getAttribute('aria-pressed'), 'true', 'Clicking Slow again shows every vendor.');
    assert.equal(await bucket('Slow').getAttribute('aria-pressed'), 'false', 'Slow is released.');
    await assertTiles('is unchanged after the filter is cleared');
    assert.equal(await vtx().locator('.vtx-context').getByRole('button', { name: /^Remove filter Verdict/ }).count(), 0, 'The verdict chip goes with it.');
    /* The chip removes the filter too, and All clears a picked bucket. */
    await bucket('Fast').click();
    await vtx().locator('.vtx-context').getByRole('button', { name: 'Remove filter Verdict: Fast' }).click();
    await rowsLoaded();
    assert.equal(await bucket('All vendors').getAttribute('aria-pressed'), 'true', 'Removing the chip shows every vendor.');
    await bucket('OK').click();
    await page.waitForFunction(() => document.querySelector('.vtx .vtx-bucket--amber')?.getAttribute('aria-pressed') === 'true');
    await bucket('All vendors').click();
    await rowsLoaded();
    assert.equal(await bucket('OK').getAttribute('aria-pressed'), 'false', 'All clears a picked bucket.');
    assert.ok(report.requests.every((row) => ['', null, 'red', 'green', 'amber', 'dead'].includes(row.verdicts)), 'Buckets send the single-verdict payload.');
    assert.equal(await toasts(), 0, 'Bucket clicks toast nothing.');
    check('buckets: All / Fast / OK / Slow / Dead each show vendor count and ₹ stuck at once (partial "n of m vendors", unknown "Not reported", real ₹0 kept); the tiles never change when a bucket is selected, even while its list loads; Dead filters to the Dead vendors with a "Dead" pill; a click filters, a second click, the chip or All clears');

    /* ─── 2b. Sorting ─────────────────────────────────────────────────
     * Every sort is asked of the server with its existing key. The column
     * head sorts the four row figures (aria-pressed marks the one in force);
     * the section's shared "Sort by" select keeps the full menu and names
     * the sort in words. */
    const sortSelect = vtx().getByRole('combobox', { name: 'Sort by', exact: true });
    assert.equal((await sortSelect.innerText()).trim(), "Turn % / month (Sir's formula)", 'The default sort is Turn, and the select says so.');
    const columnHead = vtx().getByRole('group', { name: 'Sort the vendor list' });
    assert.equal(await columnHead.getByRole('button', { name: /^Turn/ }).getAttribute('aria-pressed'), 'true', 'The Turn column is marked as the sort in force.');
    const sortBy = async (label, value) => {
        const asked = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/sales/vendor-turn'
            && new URL(request.url()).searchParams.get('sortBy') === value, { timeout: 20000 });
        await sortSelect.click();
        await page.getByRole('option', { name: label, exact: true }).click();
        await asked;
        await rowsLoaded();
        assert.equal((await sortSelect.innerText()).trim(), label, `The Sort by select shows ${label}.`);
    };
    await sortBy('Stuck capital (₹)', 'stockvalue');
    assert.equal(await columnHead.getByRole('button', { name: /^₹ Stuck/ }).getAttribute('aria-pressed'), 'true', 'The ₹ Stuck column follows the select.');
    await sortBy('Pieces received (lifetime)', 'received');
    assert.equal(await columnHead.locator('button[aria-pressed="true"]').count(), 0, 'A menu-only sort marks no column.');
    const sortByColumn = async (name, value, label) => {
        const asked = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/sales/vendor-turn'
            && new URL(request.url()).searchParams.get('sortBy') === value, { timeout: 20000 });
        await columnHead.getByRole('button', { name }).click();
        await asked;
        await rowsLoaded();
        assert.equal(await columnHead.getByRole('button', { name }).getAttribute('aria-pressed'), 'true', `${value}: the column is marked.`);
        assert.equal((await sortSelect.innerText()).trim(), label, `${value}: the select names it.`);
    };
    await sortByColumn(/^Rotation/, 'rotation', 'Rotation days (fastest first)');
    await sortByColumn(/^Sell-thru/, 'sellthru', 'Sell-through %');
    await sortByColumn(/^Turn/, 'turn', "Turn % / month (Sir's formula)");
    check('sorting: the column head and the Sort by select send the existing sort keys to the server, and both show the sort in force');

    /* ─── 3. Keyboard expansion + failed breakdown alert with Retry ─── */
    const alphaToggle = detailsButton('Synthetic vendor alpha');
    /* The disclosure is the row head, named by its own content (the vendor
       name first) and pointing at the body it opens. */
    assert.match((await alphaToggle.innerText()).trim(), /^Synthetic vendor alpha\b/, 'The disclosure names the vendor it opens.');
    assert.equal(await alphaToggle.getAttribute('aria-expanded'), 'false', 'The disclosure starts collapsed.');
    await alphaToggle.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction((node) => node.getAttribute('aria-expanded') === 'true', await alphaToggle.elementHandle());
    assert.equal(await alphaToggle.getAttribute('aria-expanded'), 'true', 'Enter expands the row on a real button.');
    const detail = await detailPanel('Synthetic vendor alpha');
    await detail.locator('.vtx-detail').waitFor();
    /* The secondary figures live here, not on the row. */
    const alphaDetail = (await detail.locator('.vtx-detail__grid').innerText()).replace(/\s+/g, ' ').toLowerCase();
    const alphaRow = (await alphaToggle.innerText()).toLowerCase();
    for (const label of ['Received', 'Sold', 'In stock', 'Months', 'Dead %', 'Window ₹']) {
        assert.ok(alphaDetail.includes(label.toLowerCase()), `The detail shows ${label}: ${alphaDetail}`);
        assert.ok(!alphaRow.includes(label.toLowerCase()), `${label} is not on the row itself: ${alphaRow}`);
    }
    const breakdownAlert = detail.getByRole('alert');
    await breakdownAlert.getByText('Category breakdown could not load', { exact: true }).waitFor();
    assert.equal(await detail.getByText('No activity in this category').count(), 0, 'A failed breakdown never reads as no activity.');
    assert.equal(await toasts(), 0, 'The breakdown failure is shown once, inline, with no toast.');
    breakdownMode = 'ok';
    const breakdownsBefore = breakdownReads.length;
    await breakdownAlert.getByRole('button', { name: 'Retry' }).click();
    /* The category name shares its cell with the unit tag (Gold Plain + "g"),
     * so match the name cell rather than an exact standalone string. */
    await detail.locator('.vtx-catrow__name').filter({ hasText: 'Gold Plain' }).first().waitFor();
    assert.ok(breakdownReads.length > breakdownsBefore, 'Retry refetches the breakdown.');
    assert.equal(await detail.getByRole('alert').count(), 0, 'The alert clears once the breakdown loads.');
    await detail.getByText('No activity in this category').first().waitFor();
    await detail.locator('.vtx-aging').waitFor();
    /* Retry removed the alert (and the button that had focus), so put the
     * keyboard back on the disclosure before collapsing the row. */
    await alphaToggle.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction((node) => node.getAttribute('aria-expanded') === 'false', await alphaToggle.elementHandle());
    assert.equal(await alphaToggle.getAttribute('aria-expanded'), 'false', 'Enter collapses the row again.');
    assert.equal(await vendorCard('Synthetic vendor alpha').getAttribute('data-open'), 'false', 'The row body closes.');
    check('keyboard expansion on a real disclosure; the detail carries the secondary figures, the aging and the breakdown; a 500 breakdown shows an alert plus a working Retry, never "No activity"; no toast');

    /* ─── 4. Failed background refresh → stale note, data kept ──────── */
    listMode = 'fail500';
    await vtx().getByRole('button', { name: 'Reload data' }).click();
    const stale = vtx().locator('[role="status"]').filter({ hasText: 'Refresh failed' }).first();
    await stale.waitFor({ timeout: 20000 });
    await rowsLoaded();
    assert.match(await stale.innerText(), /Refresh failed · showing data from /, 'The stale note names the age of the data on screen.');
    assert.equal(await toasts(), 0, 'A failed refresh is not toasted.');
    listMode = 'ok';
    await stale.getByRole('button', { name: 'Retry' }).click();
    await stale.waitFor({ state: 'detached', timeout: 20000 });
    check('a failed background refresh shows a role=status stale note with Retry while the loaded figures stay on screen');

    /* ─── 5. Min pieces: an error, never silent coercion ────────────── */
    const minPieces = vtx().locator('.vtx-filters').getByLabel('Min pieces');
    await minPieces.fill('-5');
    await vtx().getByText('Enter 0 or more', { exact: true }).waitFor();
    /* The field error sits under its own control and moves no control. */
    assertBarAligned(await barGeometry(page), '1440 with a field error', { oneRow: true });
    await page.waitForTimeout(700);
    assert.ok(
        report.requests.every((row) => row.minPieces !== '-5' && row.minPieces !== '0'),
        'An unusable threshold is never sent, and never coerced to 0.',
    );
    await minPieces.fill('100');
    await page.waitForResponse((response) => response.url().includes('minPieces=100'), { timeout: 20000 });
    assert.equal(await vtx().getByText('Enter 0 or more').count(), 0, 'A valid threshold clears the error.');
    await vtx().locator('.vtx-context').getByRole('button', { name: 'Remove filter Min pieces: 100' }).waitFor();
    check('an invalid min-pieces entry shows a field error and keeps the last good threshold instead of coercing to 0; the applied threshold shows as a removable filter');

    /* ─── 5b. A failed load under NEW filters is an error, not "stale" ─── */
    listMode = 'fail500';
    await minPieces.fill('250');
    const filterAlert = vtx().getByRole('alert').first();
    /* Batch 18: the inline error banner's title is the server's own sentence
       (the old generic "Could not load records" heading is gone). */
    await filterAlert.getByText('Vendor turn is unavailable right now.', { exact: true }).waitFor({ timeout: 20000 });
    assert.equal(
        await vtx().getByText('Synthetic vendor alpha', { exact: true }).count(), 0,
        'A failed load under new filters never leaves the previous filters’ rows on screen.',
    );
    assert.equal(
        await vtx().locator('[role="status"]').filter({ hasText: 'Refresh failed' }).count(), 0,
        'Rows belonging to other filters are never relabelled as merely stale.',
    );
    /* The buckets belonged to the old filters too: they say No data, never 0. */
    const failedBuckets = (await bucketGroup().innerText()).replace(/\s+/g, ' ');
    assert.doesNotMatch(failedBuckets, /\d+ vendors|₹/, `The buckets never carry another question's figures or a 0: ${failedBuckets}`);
    assert.match(failedBuckets, /No data/, 'The buckets say No data.');
    assert.equal(await toasts(), 0, 'The filter-change failure is shown once, inline.');
    listMode = 'ok';
    await filterAlert.getByRole('button', { name: 'Try again' }).click();
    await rowsLoaded();
    check('a failed load after a filter change shows the list error state (and No data in the buckets), never the previous filters’ rows under a stale note');

    /* ─── 6. How this is worked out + calculation guide ──────────────── */
    const how = vtx().getByRole('button', { name: 'How this is worked out' });
    assert.equal(await how.getAttribute('aria-expanded'), 'false', 'The explanation starts closed.');
    await how.click();
    assert.equal(await how.getAttribute('aria-expanded'), 'true', 'The explanation opens.');
    const howPanel = page.locator(`[id="${await how.getAttribute('aria-controls')}"]`);
    const howText = (await howPanel.innerText()).replace(/\s+/g, ' ');
    assert.match(howText, /Sell-through % ÷ months since the vendor's first piece arrived/, `The formula is stated: ${howText}`);
    assert.match(howText, /Fast Turn ≥ 3%\/month and rotation ≤ 90 days/i, `The Fast rule is stated: ${howText}`);
    assert.match(howText, /Slow Turn < 1\.5%\/month or rotation > 270 days, with under 25% of today's stock dead/i, `The Slow rule is stated: ${howText}`);
    assert.match(howText, /Dead Not Fast, and 25% or more of today's stock dead \(365\+ days\) — the Slow rule's dead-stock trigger/i, `The Dead rule is stated: ${howText}`);
    const guidePromise = context.waitForEvent('page');
    await howPanel.getByRole('button', { name: 'calculation guide' }).click();
    const guide = await guidePromise;
    await guide.waitForLoadState('domcontentloaded');
    await guide.locator('.formula').first().waitFor();
    const guideFonts = await guide.evaluate(() => ({
        body: getComputedStyle(document.body).fontFamily,
        formula: getComputedStyle(document.querySelector('.formula')).fontFamily,
        badge: getComputedStyle(document.querySelector('.badge')).backgroundColor,
        button: getComputedStyle(document.querySelector('.print')).backgroundImage,
    }));
    assert.match(guideFonts.body, /^"?Roboto Condensed"?,/, `Guide body font: ${guideFonts.body}`);
    assert.match(guideFonts.formula, /^"?Roboto Condensed"?,/, `Guide formula font: ${guideFonts.formula}`);
    assert.equal(guideFonts.button, 'none', 'The guide print button has no gradient.');
    assert.ok(/^rgb/.test(guideFonts.badge), 'Guide verdict badges resolve from the theme tokens.');
    const guideHtml = await guide.content();
    assert.doesNotMatch(guideHtml, /Courier|Segoe UI|linear-gradient/, 'The guide uses one font family and no gradient.');
    /* The guide names the same four verdicts as the page and the Excel. */
    assert.deepEqual(await guide.locator('.rules .rule h3 .badge').allInnerTexts(), ['Fast', 'OK', 'Slow', 'Dead'], 'The guide states the four verdicts.');
    assert.match(guideHtml, /Verdict classification — Fast \/ OK \/ Slow \/ Dead/);
    assert.match(await guide.locator('.kpi-strip').innerText(), /Stuck capital\s*₹13\.40 L \(16 of 18 vendors\)/i,'A partial total in the guide says how many vendors it covers.');
    assert.equal(await guide.getByRole('button', { name: 'Save as PDF / Print' }).count(), 1, 'The guide keeps a real print control.');
    report.guide = guideFonts;
    await guide.close();

    /* With a bucket selected the worked examples use only vendors that
       really have the verdict (no Dead vendor is called Fast), and a ₹ total
       no vendor reported reads "Not reported", never ₹0. */
    await bucket('Dead').click();
    await vendorCard('Synthetic vendor epsilon').waitFor();
    await vtx().getByText('Synthetic vendor alpha', { exact: true }).waitFor({ state: 'detached' });
    const deadGuidePromise = context.waitForEvent('page');
    await howPanel.getByRole('button', { name: 'calculation guide' }).click();
    const deadGuide = await deadGuidePromise;
    await deadGuide.waitForLoadState('domcontentloaded');
    await deadGuide.locator('.kpi-strip').waitFor();
    assert.match(await deadGuide.locator('.kpi-strip').innerText(), /Stuck capital\s*Not reported/i, 'Under Dead the guide\'s stuck capital is Not reported, not ₹0.');
    const deadGuideText = await deadGuide.locator('.page').innerText();
    assert.match(deadGuideText, /No fast vendor in current view/, `No Dead vendor is used as the Fast example: ${deadGuideText.slice(0, 400)}`);
    assert.match(deadGuideText, /Using Synthetic vendor epsilon[\s\S]*?Verdict: Dead/, 'The Slow example is the Dead vendor, labelled Dead.');
    await deadGuide.close();
    await bucket('Dead').click();
    await rowsLoaded();
    await how.click();
    assert.equal(await howPanel.count(), 0, 'The explanation closes again.');
    check('"How this is worked out" states the formula and the verdict rules; the printable calculation guide uses only the app font (Roboto Condensed) with token colours, no gradient, and a real print button; under the Dead bucket its examples never mislabel a vendor and its unknown ₹ total reads Not reported');

    /* ─── 7. First-load failure → one inline alert with Try again ───── */
    listMode = 'fail500';
    await freshPage();
    await open();
    const loadAlert = vtx().getByRole('alert').first();
    await loadAlert.getByText('Vendor turn is unavailable right now.', { exact: true }).waitFor({ timeout: 20000 });
    assert.equal(await toasts(), 0, 'A failed first load is shown once, inline, with no toast.');
    assert.match(await bucketGroup().innerText(), /No data/, 'The buckets say No data on a failed first load.');
    listMode = 'ok';
    await loadAlert.getByRole('button', { name: 'Try again' }).click();
    await rowsLoaded();
    check('a failed first load renders one inline alert with a working Try again and no toast');

    assert.deepEqual(report.errors, [], 'No page errors.');
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'vendor-turn-failure.png') }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(
        path.join(output, 'vendor-turn-browser.json'),
        `${JSON.stringify({ ...report, listReads: listReads.length, breakdownReads: breakdownReads.length }, null, 2)}\n`,
    );
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, viewports: report.viewports.length, errors: report.errors }, null, 2));
