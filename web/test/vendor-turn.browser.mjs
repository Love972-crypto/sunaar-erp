/* W6-05 — Vendor Turn browser fixture (UIA-09, UIA-10, UIA-20, UIA-22).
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
 * font in the page or its stylesheet, no dead .vtx-foot); shared controls
 * (no <select>, shared date fields, AppDataTable instead of a
 * button-with-role=row); missing figures shown as "Not reported" and never ₹0/0.0%;
 * a failed category breakdown as a role=alert with a working Retry (never
 * "No activity"); a failed background refresh as a role=status stale note
 * while the freshness chip reads "updated"; one error surface with no toast;
 * keyboard expansion on a real Details button; the page's own vertical
 * rhythm between filter bar, notices, KPI strip and scorecard; a failed load
 * after a filter change shown as the table's error state rather than the
 * previous filters' rows under a stale note; the Oswald-only calculation
 * guide; the min-pieces validation error instead of silent coercion; and the
 * phone filter drawer, 44px targets and no horizontal overflow at
 * 360/390/430/768/1024/1280/1440/1920; and (U106) aria-sort on the
 * scorecard's column headers that follows the chosen sort. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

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
assert.doesNotMatch(pageSource, /Segoe UI|Courier New|Arial|Helvetica/, 'Oswald is the only named font family.');
assert.doesNotMatch(pageSource, /window\.confirm|role="row"/, 'No native confirm and no button with role=row.');
assert.doesNotMatch(pageSource, /toast\.error\(vtQ\.error|if \(vtQ\.error\) toast/, 'The list error is not toasted.');
assert.match(pageSource, /breakdownError/, 'A failed breakdown is stored as an error, not an empty list.');
assert.match(pageSource, /backgroundError|staleError/, 'A failed background refresh is surfaced.');
const cssSource = await source('web/src/styles/vendor-turn.css');
assert.doesNotMatch(cssSource, /#[0-9a-fA-F]{3,8}\b|rgba?\(|linear-gradient|\d+px\b/, 'vendor-turn.css is tokenised: no hex, rgba, gradient or px literal.');
assert.doesNotMatch(cssSource, /Segoe UI|Courier|\.vtx-foot/, 'vendor-turn.css has no second font family and no dead rows-per-page footer.');
assert.match(cssSource, /--color-category-gold/, 'Category colours come from the theme tokens.');
assert.match(cssSource, /^\.page\.vtx\b/m, 'The page root owns its vertical rhythm (nothing else supplies it).');
/* U238: --space-2-5 joined the scale, so the guard checks the scale itself
   rather than banning one step: every --space-* the stylesheet reads must be
   defined in theme.css. */
const themeSource = await source('web/src/styles/theme.css');
const definedSpaces = new Set([...themeSource.matchAll(/^\s*(--space-[\w-]+)\s*:/gm)].map((m) => m[1]));
const usedSpaces = [...new Set([...cssSource.matchAll(/var\(\s*(--space-[\w-]+)/g)].map((m) => m[1]))];
assert.ok(usedSpaces.length > 0, 'vendor-turn.css reads the spacing scale.');
assert.deepEqual(usedSpaces.filter((token) => !definedSpaces.has(token)), [],
    'Only spacing tokens that exist in the theme.css scale are referenced.');
assert.doesNotMatch(pageSource, /vtx-toolbar/, 'No dead styling hooks: every vtx- class the page passes is styled.');
check('static: shared controls only, tokenised page + stylesheet, a real .page.vtx rhythm rule, no dead hooks, no toast on the list error');

/* ─── Synthetic API ────────────────────────────────────────────────── */
const user = { id: 999905, account_type: 'admin', role: 'super_admin', branch_ids: [], full_name: 'Vendor Turn QA' };
const REFRESHED = new Date().toISOString();
const SNAPSHOT = '2026-09-15';

let listMode = 'ok';        // ok | fail500
let breakdownMode = 'fail500';
const listReads = [];
const breakdownReads = [];

const ageBuckets = { piecesNormal: 40, piecesMonitor: 20, piecesPush: 10, piecesClearance: 6, piecesDead: 4 };

/* alpha: complete · beta: the API reported nothing for sell-through, stuck
 * capital, window revenue and dead % · gamma: sold out, a real zero. */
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
];
const PAGE_TWO = [{
    vendor: 'Synthetic vendor omega', verdict: 'amber', monthsRel: 8, firstArrival: '2026-01-01',
    received: 90, soldLifetime: 40, inStock: 50, sellThroughPct: 44.4, turnPctPerMonth: 5.55,
    avgRotationDays: 20, deadStockPct: 2, stuckPct: 55, avgAgeToday: 30,
    stockValue: 90000, valueLifetime: 400000, valueWindow: 0, soldWindow: 0, ...ageBuckets,
}];

const listBody = (url) => {
    const page = Number(url.searchParams.get('page')) || 1;
    return {
        page, pages: 1, total: 18, perPage: 50,
        minPieces: Number(url.searchParams.get('minPieces')) || 50,
        rows: page === 1 ? VENDORS : PAGE_TWO,
        summary: {
            vendorCount: 18, countGreen: 6, countAmber: 8, countRed: 4,
            totalReceived: 1600, totalSold: 1340, totalInStock: 260, totalDead: 4,
            totalClearance: 6, totalRevenue: 11000000, totalStockValue: 1340000, avgTurn: 3.4,
        },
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
    await context.addInitScript((qaUser) => {
        if (location.pathname === '/login') return;
        localStorage.setItem('sunaar.token', 'isolated-vendor-turn-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(qaUser));
    }, user);
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) {
            return url.origin === new URL(base).origin ? route.continue() : route.abort();
        }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        if (url.pathname === '/api/sales/vendor-turn') {
            listReads.push(url.search);
            report.requests.push({ path: url.pathname, minPieces: url.searchParams.get('minPieces') });
            if (listMode === 'fail500') return route.fulfill({ status: 500, json: { message: 'Vendor turn is unavailable right now.' } });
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
    /* The disclosure renames itself Show → Hide as it opens, so locate it by
     * its row rather than by a name that changes under the assertion. */
    const detailsButton = (vendor) => vtx()
        .locator('tbody tr', { has: page.getByText(vendor, { exact: true }) })
        .first()
        .locator('button.app-data-table__expand-button');

    /* CLEANUP-R1-G2-FU8: the four category colours, as the BROWSER resolves
       them. The only computed category assertion anywhere was one Main-Dashboard
       mix bar, at one width, in the light theme. These dots are the densest use
       of the four tokens, so they are measured here at 360 and 1440 in BOTH
       themes: each dot's painted background must equal the token's own resolved
       value, taken from document.documentElement at that moment. The contrast
       of each dot against the surface behind it is recorded as a number, so the
       owner's sign-off on the plain category tile (D-Main-Dashboard-desktop-1-1)
       has figures to look at; this run decides nothing about that. */
    const CATEGORY_DOTS = [
        ['gold-plain', '--color-category-gold'],
        ['diamond-jewellery', '--color-category-diamond'],
        ['pjws', '--color-category-pjws'],
        ['others', '--color-category-others'],
    ];
    const measureCategoryDots = (pairs) => page.evaluate((entries) => {
        const rgb = (value) => {
            const probe = document.createElement('span');
            probe.style.color = value;
            document.body.appendChild(probe);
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
        const theme = document.documentElement.dataset.theme
            || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        return entries.map(([slug, token]) => {
            const dot = document.querySelector(`.vtx-catdot--${slug}`);
            const surface = dot?.closest('.sov-card, .app-filter-bar, .page') || document.body;
            const painted = dot ? getComputedStyle(dot).backgroundColor : null;
            const behind = getComputedStyle(surface).backgroundColor;
            const declared = rgb(`var(${token})`);
            return {
                slug, token, theme, painted, declared,
                behind, contrast: painted && behind ? ratio(painted, behind) : null,
            };
        });
    }, pairs);
    report.categoryColours = [];

    /* ─── 1. Responsive sweep: drawer, targets, no overflow ─────────── */
    await freshPage();
    breakdownMode = 'fail500';
    for (const width of widths) {
        await page.setViewportSize({ width, height: 1000 });
        await open();
        await rowsLoaded();
        await page.evaluate(() => document.fonts.ready);
        assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
            `No horizontal overflow at ${width}`,
        );
        const compact = width < 768;
        const drawerTrigger = vtx().locator('.app-filter-bar__mobile .app-button').first();
        assert.equal(await drawerTrigger.isVisible(), compact, `Filters trigger visibility at ${width}`);
        assert.equal(
            await vtx().locator('.app-filter-bar__desktop').isVisible(),
            !compact,
            `Desktop filter fields visibility at ${width}`,
        );
        if (compact) {
            /* Every visible control is a real touch target before the drawer opens. */
            for (const control of await vtx().locator('button:visible').all()) {
                const box = await control.boundingBox();
                if (!box) continue;
                assert.ok(box.height >= 43.5, `${width}: ${(await control.innerText()).trim() || await control.getAttribute('aria-label')} is ${box.height}px tall`);
            }
            await drawerTrigger.click();
            const drawer = page.getByRole('dialog', { name: 'Vendor turn filters' });
            await drawer.waitFor();
            await drawer.getByLabel('Min pieces').waitFor();
            await page.keyboard.press('Escape');
            await drawer.waitFor({ state: 'detached' });
            /* useDialogFocus restores focus in a requestAnimationFrame after
               the drawer unmounts, so poll instead of reading it immediately. */
            let focusRestored = false;
            try {
                await page.waitForFunction(
                    (node) => node === document.activeElement,
                    await drawerTrigger.elementHandle(),
                    { timeout: 5000 },
                );
                focusRestored = true;
            } catch { focusRestored = false; }
            assert.ok(focusRestored, `${width}: Esc returns focus to the Filters trigger`);
            assert.ok(
                await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
                `No horizontal overflow after the drawer closes at ${width}`,
            );
        }
        if ([360, 1440].includes(width)) {
            for (const theme of ['light', 'dark']) {
                await page.evaluate((mode) => { document.documentElement.dataset.theme = mode; }, theme);
                const measured = await measureCategoryDots(CATEGORY_DOTS);
                for (const dot of measured) {
                    assert.ok(dot.painted, `${width}/${theme}: .vtx-catdot--${dot.slug} renders`);
                    assert.equal(dot.painted, dot.declared,
                        `${width}/${theme}: .vtx-catdot--${dot.slug} paints var(${dot.token}) (${dot.painted} vs ${dot.declared})`);
                    assert.equal(dot.theme, theme, 'the measurement was taken in the theme it claims');
                }
                report.categoryColours.push({ width, theme, dots: measured });
            }
            await page.evaluate(() => { delete document.documentElement.dataset.theme; });
        }
        report.viewports.push({ width, compact });
    }
    check(`filters live in a drawer below 768 with >=44px targets, no horizontal overflow at ${widths.join('/')}`);
    check('the four category dots paint their theme tokens at 360 and 1440 in both themes; their contrast against the surface is recorded');

    /* ─── 2. Shared controls and honest figures (desktop) ───────────── */
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open();
    await rowsLoaded();
    assert.equal(await page.locator('select').count(), 0, 'No raw <select> anywhere on the page.');
    assert.equal(await page.locator('button[role="row"]').count(), 0, 'No button carries role=row.');
    assert.equal(await vtx().locator('.date-display-field').count(), 2, 'Both window dates are shared date fields.');
    assert.equal(await vtx().locator('table.app-data-table__table').count(), 1, 'The scorecard is a real table.');
    assert.equal(await vtx().locator('.app-data-table .app-pagination').count(), 1, 'The attached fixed-50 pager belongs to the table.');
    await vtx().locator('.app-pagination__summary').getByText('18', { exact: true }).waitFor();

    /* Page rhythm: .page.vtx is the only rule that spaces the root children
     * apart (PageContainer supplies padding only), so measure the real gaps
     * rather than trusting the class list. */
    const rhythm = await page.evaluate(() => {
        const gapBetween = (first, second) => {
            const a = document.querySelector(first)?.getBoundingClientRect();
            const b = document.querySelector(second)?.getBoundingClientRect();
            return a && b ? Math.round(b.top - a.bottom) : null;
        };
        return {
            filtersToNotice: gapBetween('.vtx > .app-filter-bar', '.vtx > .vtx-coverage'),
            noticeToKpis: gapBetween('.vtx > .vtx-coverage', '.vtx > .kpi-strip'),
            kpisToScorecard: gapBetween('.vtx > .kpi-strip', '.vtx > .sov-card'),
        };
    });
    report.rhythm = rhythm;
    for (const [between, gap] of Object.entries(rhythm)) {
        assert.ok(gap !== null && gap >= 8, `Page rhythm ${between} is ${gap}px — the .page.vtx root gap is missing.`);
    }

    const betaRow = vtx().locator('tbody tr', { has: page.getByText('Synthetic vendor beta', { exact: true }) }).first();
    const betaText = await betaRow.innerText();
    assert.doesNotMatch(betaText, /0\.0%|₹0/, `A vendor with unreported figures never reads as 0: ${betaText.replace(/\n/g, ' | ')}`);
    assert.match(betaText, /Not reported/, 'Unreported figures render as "Not reported".');
    const alphaRow = vtx().locator('tbody tr', { has: page.getByText('Synthetic vendor alpha', { exact: true }) }).first();
    assert.match(await alphaRow.innerText(), /90\.0%/, 'A reported sell-through still renders its measured value.');
    const gammaRow = vtx().locator('tbody tr', { has: page.getByText('Synthetic vendor gamma', { exact: true }) }).first();
    assert.match(await gammaRow.innerText(), /₹0/, 'A measured zero still renders ₹0.');
    await vtx().getByText(/updated /).first().waitFor();
    assert.equal(await vtx().getByText(/^live /).count(), 0, 'The freshness chip says "updated", not "live".');
    await vtx().getByText('Stock snapshot is incomplete.', { exact: false }).waitFor();
    assert.equal(await toasts(), 0, 'Nothing is toasted on a successful load.');
    check('shared controls, real table semantics, attached pager, "Not reported" for unreported figures, measured zeros kept, "updated" chip');

    /* ─── 2b. aria-sort on the scorecard's column headers (U106) ───────── */
    const sortedHeads = async () => vtx().locator('table.app-data-table__table thead th').evaluateAll((cells) => cells
        .filter((cell) => cell.hasAttribute('aria-sort'))
        .map((cell) => ({ text: cell.textContent.trim(), sort: cell.getAttribute('aria-sort') })));
    const headsIn = (heads, sort) => heads.filter((head) => head.sort === sort).map((head) => head.text);
    let heads = await sortedHeads();
    assert.deepEqual(headsIn(heads, 'descending'), ['Turn %/mo'], 'Exactly one column, the default Turn sort, reads descending.');
    assert.equal(headsIn(heads, 'none').length, 5, 'The other five sortable columns read aria-sort="none".');
    assert.equal(heads.length, 6, 'Only the six sortable columns carry aria-sort.');
    assert.equal(await vtx().locator('.vtx-th[aria-pressed]').count(), 0, 'Sort buttons no longer carry aria-pressed; the th announces the sort.');
    const sortBy = async (label, expect) => {
        const before = listReads.length;
        await vtx().locator('table.app-data-table__table thead .vtx-th', { hasText: label }).click();
        await page.waitForFunction((expected) => {
            const cells = [...document.querySelectorAll('.vtx table.app-data-table__table thead th')];
            return cells.some((cell) => cell.getAttribute('aria-sort') === expected.sort && cell.textContent.trim() === expected.label);
        }, expect, { timeout: 20000 });
        assert.ok(listReads.length > before, `Sorting by ${label} refetches the list.`);
    };
    await sortBy('Stuck (₹)', { label: 'Stuck (₹)', sort: 'descending' });
    heads = await sortedHeads();
    assert.deepEqual(headsIn(heads, 'descending'), ['Stuck (₹)'], 'The descending mark moves to the column just picked.');
    assert.ok(headsIn(heads, 'none').includes('Turn %/mo'), 'The previous column goes back to "none".');
    await vtx().locator('.vtx-th.is-on', { hasText: 'Stuck (₹)' }).waitFor();
    /* Rotation is fastest first: the fewest days, so its day column reads ascending. */
    await sortBy('Rotation (days)', { label: 'Rotation (days)', sort: 'ascending' });
    heads = await sortedHeads();
    assert.deepEqual([headsIn(heads, 'ascending'), headsIn(heads, 'descending')], [['Rotation (days)'], []]);
    await sortBy('Turn %/mo', { label: 'Turn %/mo', sort: 'descending' });
    await rowsLoaded();
    report.ariaSort = heads;
    check('aria-sort: exactly one sorted th (descending for the figures, ascending for rotation days), the rest "none", and it moves with the sort');

    /* ─── 3. Keyboard expansion + failed breakdown alert with Retry ─── */
    const alphaToggle = detailsButton('Synthetic vendor alpha');
    assert.equal(await alphaToggle.getAttribute('aria-label'), 'Show Synthetic vendor alpha turn', 'The disclosure names the row it opens.');
    await alphaToggle.focus();
    await page.keyboard.press('Enter');
    assert.equal(await alphaToggle.getAttribute('aria-expanded'), 'true', 'Enter expands the row on a real button.');
    assert.equal(await alphaToggle.getAttribute('aria-label'), 'Hide Synthetic vendor alpha turn', 'The disclosure names its expanded state.');
    /* AppDataTable appends "details" itself, so the panel name must read once. */
    const detail = vtx().getByRole('region', { name: 'Synthetic vendor alpha turn details' });
    await detail.waitFor();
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
    /* Retry removed the alert (and the button that had focus), so put the
     * keyboard back on the disclosure before collapsing the row. */
    await alphaToggle.focus();
    await page.keyboard.press('Enter');
    assert.equal(await alphaToggle.getAttribute('aria-expanded'), 'false', 'Enter collapses the row again.');
    await detail.waitFor({ state: 'detached' });
    check('keyboard expansion on a real Details button; a 500 breakdown shows an alert plus a working Retry, never "No activity"; no toast');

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
    const minPieces = vtx().locator('.app-filter-bar__desktop').getByLabel('Min pieces');
    await minPieces.fill('-5');
    await vtx().getByText('Enter 0 or more', { exact: true }).waitFor();
    await page.waitForTimeout(700);
    assert.ok(
        report.requests.every((row) => row.minPieces !== '-5' && row.minPieces !== '0'),
        'An unusable threshold is never sent, and never coerced to 0.',
    );
    await minPieces.fill('100');
    await page.waitForResponse((response) => response.url().includes('minPieces=100'), { timeout: 20000 });
    assert.equal(await vtx().getByText('Enter 0 or more').count(), 0, 'A valid threshold clears the error.');
    check('an invalid min-pieces entry shows a field error and keeps the last good threshold instead of coercing to 0');

    /* ─── 5b. A failed load under NEW filters is an error, not "stale" ─── */
    listMode = 'fail500';
    await minPieces.fill('250');
    const filterAlert = vtx().getByRole('alert').first();
    await filterAlert.getByText('Could not load records', { exact: true }).waitFor({ timeout: 20000 });
    assert.equal(
        await vtx().getByText('Synthetic vendor alpha', { exact: true }).count(), 0,
        'A failed load under new filters never leaves the previous filters’ rows on screen.',
    );
    assert.equal(
        await vtx().locator('[role="status"]').filter({ hasText: 'Refresh failed' }).count(), 0,
        'Rows belonging to other filters are never relabelled as merely stale.',
    );
    assert.equal(await toasts(), 0, 'The filter-change failure is shown once, inline.');
    listMode = 'ok';
    await filterAlert.getByRole('button', { name: 'Try again' }).click();
    await rowsLoaded();
    check('a failed load after a filter change shows the table error state, never the previous filters’ rows under a stale note');

    /* ─── 6. Calculation guide — Oswald only, no gradient ───────────── */
    const guidePromise = context.waitForEvent('page');
    await vtx().getByRole('button', { name: 'Calculation guide' }).click();
    const guide = await guidePromise;
    await guide.waitForLoadState('domcontentloaded');
    await guide.locator('.formula').first().waitFor();
    const guideFonts = await guide.evaluate(() => ({
        body: getComputedStyle(document.body).fontFamily,
        formula: getComputedStyle(document.querySelector('.formula')).fontFamily,
        badge: getComputedStyle(document.querySelector('.badge')).backgroundColor,
        button: getComputedStyle(document.querySelector('.print')).backgroundImage,
    }));
    assert.match(guideFonts.body, /^Oswald/, `Guide body font: ${guideFonts.body}`);
    assert.match(guideFonts.formula, /^Oswald/, `Guide formula font: ${guideFonts.formula}`);
    assert.equal(guideFonts.button, 'none', 'The guide print button has no gradient.');
    assert.ok(/^rgb/.test(guideFonts.badge), 'Guide verdict badges resolve from the theme tokens.');
    const guideHtml = await guide.content();
    assert.doesNotMatch(guideHtml, /Courier|Segoe UI|linear-gradient/, 'The guide uses one font family and no gradient.');
    assert.equal(await guide.getByRole('button', { name: 'Save as PDF / Print' }).count(), 1, 'The guide keeps a real print control.');
    report.guide = guideFonts;
    await guide.close();
    check('the printable calculation guide is Oswald-only with token colours, no gradient, and a real print button');

    /* ─── 7. First-load failure → one inline alert with Try again ───── */
    listMode = 'fail500';
    await freshPage();
    await open();
    const loadAlert = vtx().getByRole('alert').first();
    await loadAlert.getByText('Could not load records', { exact: true }).waitFor({ timeout: 20000 });
    await loadAlert.getByText('Vendor turn is unavailable right now.', { exact: true }).waitFor();
    assert.equal(await toasts(), 0, 'A failed first load is shown once, inline, with no toast.');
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
