/* Incentive (₹): "Download Excel" and the what-if inside an opened payout row
 * (owner 22-Oct-2026).
 *
 * The owner asked for a second file with each person's full details, and
 * "agar store 80% kr leta to is value pr kitna earn hota · agar 5 pr ye mil
 * rha h to 10 pr kitna milta, 11 pr kitna · or ese har incentive pr chahiye,
 * UI me bhi or Excel me bhi, sabhi conditions ko leke", for everyone who
 * sees the row ("Everyone, RSO too"), while "Download CSV" stays exactly as
 * it was. The payout is mocked with the backend engine's OWN row.what_if:
 * test/fixtures/payout-what-if-sample.json is written, unedited, by
 * backend/test/incentiveWhatIf.test.js (the Nimra-like row of the owner's
 * screenshot, MMK, October 2026, as of 22-Oct, and one Showroom Manager row)
 * when WHAT_IF_OUT_DIR names a folder; regenerate it there when the engine's
 * figures change. The scripted engine has no branches table, so the RSO
 * row's showroom code (null there) is set to MMK here, as the live API sends
 * it. This fixture holds the page and the file to that payload:
 *   - under each gate note, the "If … had reached" line for that head;
 *   - Diamond's and Kitty's "Slab ladder" (Kitty one table per cycle, the
 *     three tables' columns in line, ₹ to add only on the running cycle);
 *   - the "If conditions met" card: both conditions, the three Combined
 *     lines and the scoring tiers;
 *   - a row without a what-if (the self-check dropped it) shows none of it;
 *   - Download CSV and Download Excel: the workbook (read with SheetJS from
 *     backend/node_modules) has the five sheets, Payout equals the CSV cell
 *     for cell, Report info equals the CSV's report block, the row's Details
 *     words are the panel's words, and the ladder and if-met sheets carry the
 *     panel's figures;
 *   - an RSO ('user') login sees its own row's ladder and card too;
 *   - the Showroom Manager tab: the Sale ladder in flat ₹, the 80% line;
 *   - at 375px no sideways page scroll and each slab stacks into a block,
 *     and the phone probe at 360 / 390 / 430 with the ladders open.
 * Writes: only POST /api/events/ticket (the realtime stream) is answered; any
 * other write fails the run.
 *
 * Run through web/test/run-fixtures.mjs (payout-excel-what-if), or from the
 * repo root against a local Vite server started with SUNAAR_QA_FIXTURE=1:
 *   SUNAAR_QA_NODE_MODULES=<dir containing playwright> SUNAAR_QA_BASE=http://127.0.0.1:5501 \
 *   node web/test/payout-excel-what-if.browser.mjs */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneShot, phoneSweep } from './helpers/phone-sweep.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
/* SheetJS reads the file back; it is a backend dependency and never added to web/. */
const XLSX = createRequire(new URL('../../backend/package.json', import.meta.url))('xlsx');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'payout-excel-what-if-failure.png');

const SAMPLE = JSON.parse(fs.readFileSync(new URL('./fixtures/payout-what-if-sample.json', import.meta.url), 'utf8'));
/* The payload's own month, so the run does not depend on today's date. */
const MONTH = SAMPLE.rso_payout.month;
const url = `${base}/sales/incentive?month=${MONTH}`;
const BRANCHES = [{ id: 1, code: 'MMK', name: 'Synthetic MMK' }];
const ADMIN = { id: 999999, role: 'admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };
const RSO = { id: 888771, role: 'user', account_type: 'employee', full_name: 'Synthetic RSO 771', emp_code: '771', role_display: 'RSO', branch_ids: [1] };
const COMPUTED_AT = '2026-10-22T06:50:00.000Z';

const nimra = { ...SAMPLE.rso_payout.rows[0], branch_code: SAMPLE.rso_payout.rows[0].branch_code ?? 'MMK' };
assert.ok(nimra.what_if, 'the sample row carries the engine\'s what_if');
/* A second RSO whose row the self-check left without a what-if: the page shows it exactly as before. */
const plain = {
    rso_key: 'E:772', emp_code: '772', name: 'Synthetic RSO 772', branch_code: 'MMK', branch_id: 1,
    total: 5000, base_incentive: 5000, payout_pct: 100,
    scoring: { total_score_pct: 100, payout_pct: 100, params: [
        { param_key: 'mystery_audit', label: 'Mystery Audit', section: 1, weightage: 100, target_pct: 100, base: 100, actual: 100, ach_pct: 100, score: 100, source: 'manual' }] },
    heads: { diamond: { target: 100000, actual: 250000, achievement_pct: 250, slab_rate: 2, slab_pay: 5000, total: 5000 } },
};
const round2 = (value) => Math.round(value * 100) / 100;
const RSO_PAYOUT = { ...SAMPLE.rso_payout, finalized: false, computed_at: COMPUTED_AT, rows: [nimra, plain], grandTotal: round2(nimra.total + plain.total) };
/* What the server sends an RSO login: its own row only (the rows are scoped before the what-if is attached). */
const OWN_PAYOUT = { ...RSO_PAYOUT, rows: [nimra], grandTotal: nimra.total };
const STAFF_PAYOUT = { ...SAMPLE.staff_payout, computed_at: COMPUTED_AT };
const EMPTY = (staffClass) => ({ month: MONTH, scheme: { status: 'draft' }, locked: false, staff_class: staffClass, grandTotal: 0, rows: [], finalized: false, computed_at: COMPUTED_AT });

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEETS = ['Report info', 'Payout', 'Details', 'Slab ladder', 'If conditions met'];
const words = (text) => String(text ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const inr = (value) => `₹${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

const report = { fixtureOnly: true, checks: [], unexpectedWrites: [], pageErrors: [], downloads: [] };
let session = ADMIN;
let rsoPayout = RSO_PAYOUT;

/* A CSV line's cells as values: ="0012" unwrapped, the formula guard's leading ' dropped. */
const parseCsvLine = (line) => {
    const cells = [];
    let at = 0;
    while (at <= line.length) {
        let cell = '';
        if (line[at] === '"') {
            at += 1;
            while (at < line.length) {
                if (line[at] === '"' && line[at + 1] === '"') { cell += '"'; at += 2; } else if (line[at] === '"') { at += 1; break; } else { cell += line[at]; at += 1; }
            }
        }
        while (at < line.length && line[at] !== ',') { cell += line[at]; at += 1; }
        cells.push(cell);
        at += 1;
    }
    return cells.map((cell) => { const literal = /^="(.*)"$/.exec(cell); if (literal) return literal[1]; return cell.startsWith('\'') ? cell.slice(1) : cell; });
};

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const seedSession = (user) => {
        localStorage.setItem('sunaar.token', 'synthetic-payout-token');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    };
    /* Both downloads go through URL.createObjectURL and revoke the URL in the
       same tick, which races Chrome's own fetch of it. So the exact bytes the
       page hands the browser are recorded instead (base64), with the name the
       anchor saves them under. Nothing else on this page makes an object URL. */
    const recordDownloads = () => {
        window.__sunaarDownloads = [];
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
            const entry = { type: blob?.type || '', name: null, b64: null };
            window.__sunaarDownloads.push(entry);
            try {
                blob.arrayBuffer().then((buffer) => {
                    const bytes = new Uint8Array(buffer);
                    let text = '';
                    for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000));
                    entry.b64 = btoa(text);
                }, () => { entry.b64 = ''; });
            } catch { entry.b64 = ''; }
            return create(blob);
        };
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function recordName() {
            const last = window.__sunaarDownloads[window.__sunaarDownloads.length - 1];
            if (this.download && last && !last.name) last.name = this.download;
            return click.call(this);
        };
    };
    const answer = async (route) => {
        const request = route.request();
        const address = new URL(request.url());
        if (!address.pathname.startsWith('/api/')) return address.origin === new URL(base).origin ? route.continue() : route.abort();
        if (address.pathname === '/api/auth/me') return route.fulfill({ json: { user: session } });
        const live = answerLiveEvents(route);
        if (live) return live;
        if (request.method() !== 'GET') {
            report.unexpectedWrites.push(`${request.method()} ${address.pathname}`);
            return route.fulfill({ status: 500, json: { message: 'Unexpected write in the payout fixture.' } });
        }
        if (address.pathname === '/api/targets/branches') return route.fulfill({ json: BRANCHES });
        if (address.pathname === '/api/targets/incentive-payout') {
            const staffClass = address.searchParams.get('staff_class');
            if (!staffClass) return route.fulfill({ json: rsoPayout });
            return route.fulfill({ json: staffClass === 'store_manager' ? STAFF_PAYOUT : EMPTY(staffClass) });
        }
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated data unavailable' } });
    };
    const openContext = async (user, options = {}) => {
        const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
        await context.addInitScript(seedSession, user);
        await context.addInitScript(recordDownloads);
        await context.route('**/*', answer);
        const opened = await context.newPage();
        opened.setDefaultTimeout(15000);
        opened.setDefaultNavigationTimeout(60000);
        opened.on('pageerror', (error) => report.pageErrors.push(error.message));
        return { context, page: opened };
    };

    const rowHead = (p, emp) => p.locator('.tva-perf-head--rso').filter({ hasText: emp });
    const panelOf = (p, name) => p.getByRole('region', { name: `Payout details for ${name}`, exact: true });
    const headCard = (panel, label) => panel.locator('.tva-perf-grid > .tva-mini').filter({
        has: panel.page().locator('.tva-mini__head-name', { hasText: new RegExp(`^${label.replace(/[/()]/g, '\\$&')}$`) }),
    });
    const openLadder = async (card) => {
        const toggle = card.getByRole('button', { name: 'Slab ladder', exact: true });
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        await card.locator('.tva-ladder__table').first().waitFor();
    };
    /* One table's rows as the reader sees them: [slab, needs, rate, at this rate, if reached, (all met), today]. */
    const tableRows = (table) => table.locator('tbody tr').evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.innerText.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim())));
    const columnLefts = (table) => table.locator('thead th').evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().left)));
    const takeDownload = async (p, name, count) => {
        await p.waitForFunction((n) => (window.__sunaarDownloads || []).filter((entry) => entry.name && entry.b64 !== null).length >= n, count);
        const entry = (await p.evaluate(() => window.__sunaarDownloads.filter((item) => item.name))).at(-1);
        assert.equal(entry.name, name, 'the saved file name');
        report.downloads.push({ name: entry.name, type: entry.type, bytes: Buffer.from(entry.b64, 'base64').length });
        return { ...entry, bytes: Buffer.from(entry.b64, 'base64') };
    };
    const clickAction = async (p, label) => {
        const button = p.getByRole('button', { name: label, exact: true });
        /* Secondary actions sit behind "More actions" on a phone. */
        if (!(await button.isVisible())) await p.getByRole('button', { name: 'More actions', exact: true }).click();
        await button.click();
    };

    /* ── 1. Admin, 1440px: the opened row ─────────────────────────────── */
    ({ page } = await openContext(ADMIN, { viewport: { width: 1440, height: 900 } }));
    await page.goto(url);
    await rowHead(page, '771').waitFor();
    const panel = panelOf(page, nimra.name);
    /* While the row is closed its ladder toggles are out of the Tab order (the region stays in the document). */
    const closedTabIndex = await page.locator('#payout-E-771 .tva-ladder__toggle').evaluateAll((buttons) => buttons.map((button) => button.tabIndex));
    assert.deepEqual(closedTabIndex, [-1, -1, -1], 'Diamond, Antique and Kitty ladders, out of the Tab order while the row is closed');
    await rowHead(page, '771').click();
    await panel.locator('.tva-ifmet').waitFor();

    /* Under each gate note, the line for that head ("agar store 80% kar leta"), on today's figures. */
    const ifMetLines = (await panel.locator('.tva-mini__ifmet').allInnerTexts()).map(words);
    assert.deepEqual(ifMetLines, [
        'If store sale had reached 80%: ₹1,358 → ₹1,629 on today\'s figures · MMK needs ₹99,55,570 more',
        'If store sale had reached 80%: ₹11,479 → ₹14,348 on today\'s figures · MMK needs ₹99,55,570 more',
        'If your collection had reached 75%: ₹23,035 → ₹27,100 on today\'s figures · ₹75,000 more collection needed',
    ]);
    report.checks.push({ gateIfMetLines: 'pass' });

    /* Diamond's ladder: every slab on today's own sale ₹5,43,017. */
    const diamondCard = headCard(panel, 'Diamond');
    await openLadder(diamondCard);
    assert.equal(words(await diamondCard.locator('.tva-ladder__value').innerText()), 'Paid on own sale less special-tag sale: ₹5,43,017 today.');
    const diamondTable = diamondCard.locator('.tva-ladder__table');
    assert.deepEqual((await diamondTable.locator('thead th').allInnerTexts()).map(words),
        ['Slab', 'Needs', 'Rate', 'At this rate', 'If reached', 'If reached, all conditions met', 'Today']);
    const diamondRows = await tableRows(diamondTable);
    assert.deepEqual(diamondRows, [
        ['Slab 1', 'share ≥ 0%', '0.2%', '₹1,086', 'pays ₹1,086 incentive ₹35,800', 'pays ₹1,086 incentive ₹38,669', ''],
        ['Slab 2', 'share ≥ 5%', '0.25%', '₹1,358', 'pays ₹1,086 at Slab 1 (0.2%) incentive ₹35,800', 'pays ₹1,358 incentive ₹38,941', 'paid today'],
        ['Slab 3', 'share ≥ 7.5%', '0.3%', '₹1,629', 'pays ₹1,358 at Slab 2 (0.25%) incentive ₹36,071', 'pays ₹1,629 incentive ₹39,212', 'reached (−1 slab)'],
        ['Slab 4', 'share ≥ 10%', '0.35%', '₹1,901', 'pays ₹1,629 at Slab 3 (0.3%) incentive ₹36,343', 'pays ₹1,901 incentive ₹39,484',
            'add ₹23,52,475 → pays ₹8,686 · incentive ₹43,400'],
    ]);
    assert.equal(await diamondTable.locator('tbody tr.is-paid').count(), 1, 'one paid slab, bold');
    assert.equal(await diamondTable.locator('tbody tr.is-reached').count(), 1, 'the reached slab is marked');
    report.checks.push({ diamondLadder: 'pass' });

    /* Kitty's ladder: one table per cycle, titled with the cycle and its Final Value; ₹ to add on the running P3 only. */
    const kittyCard = headCard(panel, 'Kitty');
    await openLadder(kittyCard);
    const kittyTables = kittyCard.locator('.tva-ladder__table');
    assert.equal(await kittyTables.count(), 3);
    assert.deepEqual((await kittyCard.locator('.tva-ladder__caption').allInnerTexts()).map(words),
        ['P1 · 1–10 Oct · Final Value ₹99,000', 'P2 · 11–20 Oct · Final Value ₹1,72,000', 'P3 · 21–31 Oct · Final Value ₹0 · running']);
    const [p1, p2, p3] = [await tableRows(kittyTables.nth(0)), await tableRows(kittyTables.nth(1)), await tableRows(kittyTables.nth(2))];
    assert.deepEqual(p1.map((row) => row[3]), ['₹2,970', '₹4,950', '₹8,415', '₹9,900']);
    assert.deepEqual(p2.map((row) => row[3]), ['₹5,160', '₹8,600', '₹14,620', '₹17,200']);
    assert.deepEqual(p1.map((row) => row.at(-1)), ['', '', 'paid today', 'reached (−1 slab)']);
    assert.equal([...p1, ...p2].some((row) => /add ₹/.test(row.at(-1))), false, 'a closed cycle has nothing to add');
    assert.deepEqual(p3.map((row) => row.at(-1)), ['paid today', 'add ₹20,500 → pays ₹615 · incentive ₹36,686',
        'add ₹41,000 → pays ₹2,050 · incentive ₹38,121', 'add ₹61,500 → pays ₹5,228 · incentive ₹41,299']);
    assert.deepEqual(p1.map((row) => row[1]), ['≥ 0% of the cycle target', '≥ 50% of the cycle target', '≥ 100% of the cycle target', '≥ 150% of the cycle target']);
    /* The owner's alignment rule: the three cycle tables split the width the same way. */
    const lefts = [await columnLefts(kittyTables.nth(0)), await columnLefts(kittyTables.nth(1)), await columnLefts(kittyTables.nth(2))];
    assert.deepEqual(lefts[1], lefts[0], 'P2 columns in line with P1');
    assert.deepEqual(lefts[2], lefts[0], 'P3 columns in line with P1');
    report.checks.push({ kittyLadder: 'pass', kittyColumnsAligned: lefts[0] });

    /* Kitty on bill and a special pay get no ladder ("special tag jese mt krna"). */
    assert.equal(await headCard(panel, 'Kitty on bill').getByRole('button', { name: 'Slab ladder' }).count(), 0);

    /* "If conditions met": both conditions, the three Combined lines, the scoring tiers. */
    const card = panel.getByRole('group', { name: `If conditions met for ${nimra.name}`, exact: true });
    const items = await card.locator('.tva-ifmet__item').evaluateAll((nodes) => nodes.map((node) => ({
        what: node.querySelector('.tva-ifmet__what')?.innerText ?? '',
        effect: node.querySelector(':scope > .tva-mini__sub')?.innerText ?? '',
        result: node.querySelector('.tva-ifmet__result')?.innerText ?? '',
    })));
    const itemWords = items.map((item) => ({ what: words(item.what), effect: words(item.effect), result: words(item.result) }));
    assert.deepEqual(itemWords.slice(0, 5), [
        { what: 'If store sale had reached 80% (now 72.34%; MMK needs ₹99,55,570 more)',
            effect: 'Diamond slab 0.25% → 0.3%: ₹1,358 → ₹1,629 · Antique / PJWS slab 0.2% → 0.25%: ₹11,479 → ₹14,348',
            result: 'Incentive ₹36,071 → ₹39,212 (+₹3,141) on today\'s figures' },
        { what: 'If your collection had reached 75% (now 60%; ₹75,000 more collection needed)',
            effect: 'Kitty P1 8.5% → 10%: ₹8,415 → ₹9,900 · Kitty P2 8.5% → 10%: ₹14,620 → ₹17,200',
            result: 'Incentive ₹36,071 → ₹40,136 (+₹4,065) on today\'s figures' },
        { what: 'If every condition were met',
            effect: 'Diamond slab 0.25% → 0.3%: ₹1,358 → ₹1,629 · Antique / PJWS slab 0.2% → 0.25%: ₹11,479 → ₹14,348 · Kitty P1 8.5% → 10%: ₹8,415 → ₹9,900 · Kitty P2 8.5% → 10%: ₹14,620 → ₹17,200',
            result: 'Incentive ₹36,071 → ₹43,277 (+₹7,206)' },
        { what: 'Top slab on every head, every condition met',
            effect: 'Diamond slab 0.25% → 0.35%: ₹1,358 → ₹1,901 · Antique / PJWS slab 0.2% → 0.3%: ₹11,479 → ₹17,218 · Kitty P1 8.5% → 10%: ₹8,415 → ₹9,900 · Kitty P2 8.5% → 10%: ₹14,620 → ₹17,200 · Kitty P3 3% → 10%: ₹0 → ₹0',
            result: 'Incentive ₹36,071 → ₹46,418 (+₹10,347)' },
        { what: 'Top slab on every head, every condition met, best scoring tier (payout 120%)',
            effect: 'Diamond slab 0.25% → 0.35%: ₹1,358 → ₹1,901 · Antique / PJWS slab 0.2% → 0.3%: ₹11,479 → ₹17,218 · Kitty P1 8.5% → 10%: ₹8,415 → ₹9,900 · Kitty P2 8.5% → 10%: ₹14,620 → ₹17,200 · Kitty P3 3% → 10%: ₹0 → ₹0',
            result: 'Incentive ₹36,071 → ₹55,702 (+₹19,631) · before scoring ₹36,071 → ₹46,418' },
    ]);
    assert.equal(itemWords[5].what, 'Score 95% today · payout 100% of ₹36,071');
    const tierLines = await card.locator('.tva-ifmet__tiers .tva-mini__prow').evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent.trim())));
    assert.deepEqual(tierLines, [
        ['score 0%–90% · payout 90%', '₹32,464'], ['score 90.1%–100.99% · payout 100% · today', '₹36,071'],
        ['score 101%–124.99% · payout 110%', '₹39,678'], ['score 125% or more · payout 120%', '₹43,285']]);
    /* A gain is said in words; the colour only rides on top. */
    assert.ok(itemWords.slice(0, 5).every((item) => /\(\+₹[\d,]+\)/.test(item.result)));
    report.checks.push({ ifConditionsMetCard: 'pass', items: itemWords.length });

    /* A row without a what-if reads exactly as before: no ladder, no if-met line, no card. */
    await rowHead(page, '772').click();
    const plainPanel = panelOf(page, plain.name);
    await plainPanel.locator('.tva-mini').first().waitFor();
    assert.equal(await plainPanel.getByRole('button', { name: 'Slab ladder' }).count(), 0);
    assert.equal(await plainPanel.locator('.tva-ifmet, .tva-mini__ifmet').count(), 0);
    await rowHead(page, '772').click();
    report.checks.push({ rowWithoutWhatIf: 'nothing extra' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways page scroll at 1440');
    await phoneShot(page, path.join(output, 'payout-excel-what-if-1440.png'));

    /* ── 2. The downloads ─────────────────────────────────────────────── */
    /* Open the bill-wise list, so every Details line has its words on the panel. */
    await headCard(panel, 'Kitty on bill').getByRole('button', { name: 'Bill-wise list', exact: true }).click();
    await headCard(panel, 'Kitty on bill').locator('.tva-mini__periods').waitFor();
    const panelText = words(await panel.innerText());
    /* The scoring block and the row's face (Actual / Final) lay their figures out in separate cells, so a scoring or
       total line is matched piece by piece on the whole card's text, spaces and case aside. */
    const squash = (text) => words(text).replace(/\s+/g, '').toLowerCase();
    const cardText = squash(await page.locator('.tva-rso-card').filter({ has: page.locator('#payout-E-771') }).textContent());
    await clickAction(page, 'Download CSV');
    const csvFile = await takeDownload(page, `incentive-rso-${MONTH}.csv`, 1);
    await clickAction(page, 'Download Excel');
    const xlsxFile = await takeDownload(page, `incentive-rso-${MONTH}.xlsx`, 2);
    assert.equal(xlsxFile.type, XLSX_MIME);
    const csv = csvFile.bytes.toString('utf8').replace(/^\uFEFF/, '');
    const [block, ...tableParts] = csv.split(/\r?\n\r?\n/);
    const table = tableParts.join('\n').split(/\r?\n/).filter(Boolean).map(parseCsvLine);
    const book = XLSX.read(xlsxFile.bytes, { type: 'buffer' });
    assert.deepEqual(book.SheetNames, SHEETS);
    const grid = (name) => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, defval: null, raw: true, blankrows: true });
    const filled = (row) => row.some((cell) => cell !== null && cell !== '');

    /* Payout = the CSV, cell for cell (the CSV itself is pinned byte for byte by the unit tests). */
    const payoutGrid = grid('Payout').filter(filled).map((row) => row.slice(0, table[0].length).map((cell) => (cell === null ? '' : String(cell))));
    assert.deepEqual(payoutGrid, table, 'Payout sheet = the CSV');
    assert.equal(table.length, 3, 'a header and two RSOs');
    /* Report info = the CSV's report block (Generated at is a moment of its own click), plus "Sheets". */
    const blockPairs = block.split(/\r?\n/).map(parseCsvLine).map(([key, value]) => [key.replace(/^# /, ''), value]);
    const info = grid('Report info').filter(filled).slice(1);
    const withoutTime = (pairs) => pairs.filter(([key]) => key !== 'Generated at');
    assert.deepEqual(withoutTime(info).slice(0, -1), withoutTime(blockPairs));
    assert.deepEqual(info.at(-1), ['Sheets', 'Payout · Details · Slab ladder · If conditions met']);
    report.checks.push({ payoutEqualsCsv: 'pass', reportInfoEqualsCsvBlock: 'pass' });

    /* Details: the row's words are the panel's words. A head line, a gate note, an if-met line, a cycle, a bill are
       on the panel as they are; a scoring or total line joins the panel's separate figures with " · ". */
    const details = grid('Details');
    assert.deepEqual(details[0], ['Emp Code', 'Name', 'Showroom', 'Head', 'Line', 'Detail', 'Target (₹)', 'Achieved (₹)', 'Ach %', 'Net (₹)', 'Slab rate', 'Amount (₹)']);
    const nimraLines = details.slice(1).filter((row) => row[0] === '771');
    assert.ok(nimraLines.length >= 15, `Details lines for 771: ${nimraLines.length}`);
    const missing = [];
    for (const row of nimraLines) {
        const [head, line, detail] = [row[3], row[4], words(row[5])];
        if (head !== 'Scoring' && head !== 'Total') {
            if (!panelText.includes(detail)) missing.push(`${head} / ${line}: ${detail}`);
            continue;
        }
        /* "weight 100" / "score 95": the panel shows the figure under its column. */
        for (const piece of detail.split(' · ').map((item) => item.replace(/^(weight|score) /, ''))) {
            if (!cardText.includes(squash(piece))) missing.push(`${head} / ${line}: ${piece}`);
        }
    }
    assert.deepEqual(missing, [], 'every Details line of 771 reads on the opened panel');
    assert.deepEqual(nimraLines.filter((row) => row[4] === 'If met').map((row) => row[5]), ifMetLines);
    assert.equal(details.slice(1).filter((row) => row[0] === '772' && /If met/.test(String(row[4]))).length, 0);
    report.checks.push({ detailsEqualPanel: 'pass', lines: nimraLines.length });

    /* Slab ladder sheet: the panel's figures, to the paisa (the panel rounds to the rupee). */
    const ladder = grid('Slab ladder');
    const LH = ladder.findIndex((row) => row[0] === 'Emp Code');
    const head = ladder[LH];
    const col = (rows, name) => rows.map((row) => row[head.indexOf(name)]);
    const ladderRows = ladder.slice(LH + 1).filter((row) => row[0] === '771');
    const diamondSheet = ladderRows.filter((row) => row[3] === 'Diamond');
    assert.deepEqual(col(diamondSheet, 'At this rate (₹)'), [1086.03, 1357.54, 1629.05, 1900.56]);
    assert.deepEqual(col(diamondSheet, 'At this rate (₹)').map(inr), diamondRows.map((row) => row[3]));
    assert.deepEqual(col(diamondSheet, 'If reached, all conditions met: incentive (₹)'), [38669.19, 38940.7, 39212.2, 39483.71]);
    assert.deepEqual(col(diamondSheet, '₹ to add'), [null, null, null, 2352475]);
    const kittySheet = ladderRows.filter((row) => row[3] === 'Kitty');
    assert.deepEqual([...new Set(col(kittySheet, 'Cycle'))], ['P1 · 1–10 Oct', 'P2 · 11–20 Oct', 'P3 · 21–31 Oct']);
    assert.deepEqual(col(kittySheet.filter((row) => row[4] !== 'P3 · 21–31 Oct'), '₹ to add').filter((value) => value !== null), []);
    assert.deepEqual(col(kittySheet.filter((row) => row[4] === 'P3 · 21–31 Oct'), '₹ to add'), [null, 20500, 41000, 61500]);
    /* The row without a what-if gets one line saying why, no slab rows. */
    const plainLadder = ladder.slice(LH + 1).filter((row) => row[0] === '772');
    assert.equal(plainLadder.length, 1);
    assert.match(String(plainLadder[0][3]), /could not be re-checked/);
    /* If conditions met sheet: the card's words. */
    const ifMet = grid('If conditions met');
    const IH = ifMet.findIndex((row) => row[0] === 'Emp Code');
    const metRows = ifMet.slice(IH + 1).filter((row) => row[0] === '771');
    assert.deepEqual(metRows.map((row) => row[6]), itemWords.slice(0, 5).map((item) => item.effect));
    assert.deepEqual(metRows.map((row) => row[8]), [39212.2, 40136.06, 43277.2, 46418.34, 55702.01]);
    report.checks.push({ ladderSheetEqualsPanel: 'pass', ifMetSheetEqualsCard: 'pass' });
    fs.writeFileSync(path.join(output, `payout-excel-what-if-incentive-rso-${MONTH}.xlsx`), xlsxFile.bytes);

    /* ── 3. Showroom Manager tab: flat ₹ Sale ladder, the 80% line ───── */
    await page.getByRole('tab', { name: 'Showroom Manager', exact: true }).click();
    await rowHead(page, '901').waitFor();
    await rowHead(page, '901').click();
    const staffRow = STAFF_PAYOUT.rows[0];
    const staffPanel = panelOf(page, staffRow.name);
    await staffPanel.locator('.tva-ifmet').waitFor();
    assert.deepEqual((await staffPanel.locator('.tva-mini__ifmet').allInnerTexts()).map(words), [
        'If store sale had reached 80%: ₹675 → ₹1,350 on today\'s figures · MMK needs ₹5,00,000 more',
        'If store sale had reached 80%: ₹500 → ₹1,500 on today\'s figures · MMK needs ₹5,00,000 more']);
    const saleCard = headCard(staffPanel, 'Sale');
    await openLadder(saleCard);
    const saleRows = await tableRows(saleCard.locator('.tva-ladder__table'));
    assert.deepEqual(saleRows.map((row) => row.slice(0, 4)), [
        ['Slab 1', '≥ 0% of target', '₹1,000', '₹1,000'], ['Slab 2', '≥ 80% of target', '₹2,500', '₹2,500'], ['Slab 3', '≥ 100% of target', '₹5,000', '₹5,000']]);
    assert.equal(words(await saleCard.locator('.tva-ladder__value').innerText()), 'Each slab pays a flat amount (the showroom\'s sale today: ₹75,00,000).');
    await clickAction(page, 'Download Excel');
    const staffXlsx = await takeDownload(page, `incentive-store_manager-${MONTH}.xlsx`, 3);
    const staffBook = XLSX.read(staffXlsx.bytes, { type: 'buffer' });
    assert.deepEqual(staffBook.SheetNames, SHEETS);
    const staffLadder = XLSX.utils.sheet_to_json(staffBook.Sheets['Slab ladder'], { header: 1, defval: null, raw: true });
    assert.deepEqual([...new Set(staffLadder.filter((row) => row[0] === '901').map((row) => row[3]))], ['Sale', 'Diamond', 'Antique / PJWS', 'Kitty', 'Scoring payout']);
    report.checks.push({ staffTab: 'pass' });
    await page.context().close();

    /* ── 4. 375px: no sideways scroll, each slab a stacked block ──────── */
    ({ page } = await openContext(ADMIN, { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true }));
    await page.goto(url);
    await rowHead(page, '771').click();
    const phonePanel = panelOf(page, nimra.name);
    await phonePanel.locator('.tva-ifmet').waitFor();
    await openLadder(headCard(phonePanel, 'Diamond'));
    await openLadder(headCard(phonePanel, 'Kitty'));
    const stack = await phonePanel.locator('.tva-ladder__table').evaluateAll((tables) => tables.map((tableNode) => {
        const box = tableNode.getBoundingClientRect();
        const head = tableNode.querySelector('thead').getBoundingClientRect();
        return {
            width: Math.round(box.width),
            headHidden: head.width <= 1 && head.height <= 1,
            rows: [...tableNode.querySelectorAll('tbody tr')].map((row) => {
                const r = row.getBoundingClientRect();
                const figures = [...row.querySelectorAll('.tva-ladder__fig')].map((cell) => {
                    const c = cell.getBoundingClientRect();
                    const lines = cell.querySelector('.tva-ladder__lines').getBoundingClientRect();
                    return { full: Math.abs(c.width - r.width) <= 1, rightAligned: Math.abs(lines.right - c.right) <= 1 };
                });
                return { display: getComputedStyle(row).display, inside: r.left >= box.left - 1 && r.right <= box.right + 1, figures };
            }),
        };
    }));
    assert.equal(stack.length, 4, 'Diamond + three Kitty cycles');
    for (const tableInfo of stack) {
        assert.equal(tableInfo.headHidden, true, 'the column heads stay for screen readers only');
        for (const row of tableInfo.rows) {
            assert.equal(row.display, 'grid', 'each slab is a stacked block');
            assert.equal(row.inside, true, 'a slab block stays inside its card');
            assert.ok(row.figures.length >= 3 && row.figures.every((figure) => figure.full && figure.rightAligned), 'each figure on a line of its own, its amount right-aligned');
        }
    }
    const sideways = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth,
        body: [...document.querySelectorAll('.ax-screen-body')].map((el) => el.scrollWidth - el.clientWidth) }));
    assert.ok(sideways.doc <= sideways.vw && sideways.body.every((extra) => extra <= 0), `no sideways page scroll at 375: ${JSON.stringify(sideways)}`);
    await phoneShot(page, path.join(output, 'payout-excel-what-if-375.png'));
    /* On a phone the downloads sit behind "More actions"; the Excel still builds. */
    await clickAction(page, 'Download Excel');
    const phoneXlsx = await takeDownload(page, `incentive-rso-${MONTH}.xlsx`, 1);
    assert.deepEqual(XLSX.read(phoneXlsx.bytes, { type: 'buffer' }).SheetNames, SHEETS);
    report.checks.push({ width: 375, stacked: 'pass', overflow: 'none' });
    await page.context().close();

    /* ── 5. An RSO login: its own row, with its ladder and card ─────────── */
    session = RSO;
    rsoPayout = OWN_PAYOUT;
    ({ page } = await openContext(RSO, { viewport: { width: 1440, height: 900 } }));
    await page.goto(url);
    await rowHead(page, '771').waitFor();
    assert.equal(await page.locator('.tva-perf-head--rso').count(), 1, 'only its own row');
    assert.deepEqual((await page.getByRole('tab').allInnerTexts()).map(words), ['RSO']);
    await rowHead(page, '771').click();
    const ownPanel = panelOf(page, nimra.name);
    await ownPanel.locator('.tva-ifmet').waitFor();
    const ownDiamond = headCard(ownPanel, 'Diamond');
    await openLadder(ownDiamond);
    assert.deepEqual(await tableRows(ownDiamond.locator('.tva-ladder__table')), diamondRows, 'the RSO reads the same ladder as the admin');
    assert.equal(await ownPanel.locator('.tva-ifmet__item').count(), items.length);
    await clickAction(page, 'Download Excel');
    const ownXlsx = await takeDownload(page, `incentive-rso-${MONTH}.xlsx`, 1);
    const ownBook = XLSX.read(ownXlsx.bytes, { type: 'buffer' });
    const ownInfo = XLSX.utils.sheet_to_json(ownBook.Sheets['Report info'], { header: 1, defval: null, raw: true });
    assert.equal(ownInfo.find((row) => row[0] === 'Scope')?.[1], 'Your own payout');
    const ownLadder = XLSX.utils.sheet_to_json(ownBook.Sheets['Slab ladder'], { header: 1, defval: null, raw: true });
    assert.equal(ownLadder.filter((row) => row[0] === '771' && row[3] === 'Diamond').length, 4);
    await phoneShot(page, path.join(output, 'payout-excel-what-if-rso-login-1440.png'));
    report.checks.push({ rsoLogin: 'own row, ladder, card and Excel' });
    await page.context().close();
    session = ADMIN;
    rsoPayout = RSO_PAYOUT;

    /* ── 6. Phone probe at 360 / 390 / 430 with both ladders open ─────── */
    report.phoneLayout = [];
    await phoneSweep(browser, {
        name: 'payout-excel-what-if', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, ADMIN); await phoneContext.addInitScript(recordDownloads); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [{ label: 'row open, ladders open', open: async (phone) => {
            await phone.goto(url);
            await rowHead(phone, '771').click();
            const opened = panelOf(phone, nimra.name);
            await opened.locator('.tva-ifmet').waitFor();
            await openLadder(headCard(opened, 'Diamond'));
            await openLadder(headCard(opened, 'Kitty'));
        } }],
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    assert.deepEqual(report.unexpectedWrites, [], 'a read-only payout page writes nothing but the stream ticket');
    assert.ok(liveEventsStats.tickets > 0, 'the realtime stream ticket was requested');
    assert.deepEqual(report.pageErrors, [], 'no page errors');
    report.liveEvents = { tickets: liveEventsStats.tickets, streams: liveEventsStats.streams };
    fs.writeFileSync(path.join(output, 'payout-excel-what-if.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
} catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'payout-excel-what-if-failure.png') }).catch(() => {});
    console.error(error);
    process.exitCode = 1;
} finally {
    await browser.close();
}
