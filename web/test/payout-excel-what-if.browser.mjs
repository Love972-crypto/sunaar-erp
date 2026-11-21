/* Incentive (₹): "Download Excel" and the what-if inside an opened payout row
 * (owner 22-Oct-2026), round 2.
 *
 * The owner asked for a second file with each person's full details, and
 * "agar store 80% kr leta to is value pr kitna earn hota · agar 5 pr ye mil
 * rha h to 10 pr kitna milta, 11 pr kitna · or ese har incentive pr chahiye,
 * UI me bhi or Excel me bhi, sabhi conditions ko leke", for everyone who
 * sees the row ("Everyone, RSO too"), while "Download CSV" stays exactly as
 * it was. Round 2 (13:05–13:37: "ek 10th class ka bacha bhi samjh jaye esa
 * bnao", Simple English, "curnet opporchunaty ke base pr") replaced round 1's
 * "Slab ladder" tables, "If … had reached" lines and "If conditions met"
 * card with: under each slab head its value, "You get … now", one small slab
 * table ("← you get this now", "← if store sale reaches 80%", "(top slab)")
 * and the next slab in one line; Kitty with cycles shows only the running
 * cycle's table; one "What you could get" box. Round 3 (14:55–15:00: "Muje
 * Diamond, PJWS, Kitty ka alag alag sheet bna do … colon wise chaiye",
 * "purani 2 sheet hata do") made the Excel one sheet per head, column-wise,
 * and removed "Details" and "Slab table".
 * The payout is mocked with the backend engine's OWN row.what_if:
 * test/fixtures/payout-what-if-sample.json is written, unedited, by
 * backend/test/incentiveWhatIf.test.js (the Nimra-like row of the owner's
 * screenshot, MMK, October 2026, as of 22-Oct, and one Showroom Manager row)
 * when WHAT_IF_OUT_DIR names a folder; regenerate it there when the engine's
 * figures change. The scripted engine has no branches table, so the RSO
 * row's showroom code (null there) is set to MMK here, as the live API sends
 * it. This fixture holds the page and the file to that payload:
 *   - Diamond and Antique: the sale, the slab now and why, every slab on this
 *     sale with its marker, the next slab (and, when today's condition keeps
 *     that pay a slab down, the rate it is paid at and why);
 *   - Kitty: only the running P3's table (what adding Kitty does), one line
 *     that every "Then P3 pays" is a slab down while collection is below 75%,
 *     and P1 / P2 over: more Kitty does not change them, collection can;
 *   - the "What you could get" box: now, both conditions, both, every top
 *     slab, the two higher scoring tiers, top + best score, the note;
 *   - a row without a what-if (the self-check dropped it) shows none of it;
 *   - a month that is over (13:37, "curnet opporchunaty ke base pr": the
 *     server sends no what-if then; a stale key with running false is
 *     ignored too) shows no slab table and no box; its Excel's "What you
 *     could get" says "This month is over, so there is nothing more to
 *     reach." and each head sheet has no possibility column and one top row
 *     saying why;
 *   - Download CSV and Download Excel: the workbook (read with SheetJS from
 *     backend/node_modules) has Report info, Payout, one sheet per head
 *     (Diamond, Antique - PJWS, Kitty, Kitty on bill), Scoring and What you
 *     could get; Payout equals the CSV cell for cell, Report info equals the
 *     CSV's report block, and every head sheet's figures are the panel's
 *     (each slab on this sale, the condition met, the next slab and the rate
 *     it is paid at, each Kitty cycle, each bill, the scoring tiers);
 *   - an RSO ('user') login sees its own row's tables and box too;
 *   - the Showroom Manager tab: the flat ₹ Sale slabs, the 80% marker;
 *   - at 360 / 375 / 390 / 430px no sideways page scroll, the month-level
 *     tables stay tables with every slab row the same height and the amounts
 *     in one column, the running Kitty table stacks one line per slab, and
 *     the phone probe at 360 / 390 / 430 with the row open.
 * Evidence: the whole page with the row open at 1440 and at 390 (and 375),
 * plus crops of the opened card (1440, 390) and, at 390, of Diamond, Kitty
 * and the box, since the opened page is very tall on a phone; and the three
 * workbooks the page built (RSO this month, Showroom Manager, RSO last month).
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
assert.ok(nimra.what_if?.running, 'the sample row carries the engine\'s what_if for a running month');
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
/* A month that is over: the month before the payload's own (always before today's IST month, which is what the page
   compares with). The server sends no what_if then (round 2); 771 carries a stale key with running false here, so the
   page's own guard is held too, and 772 has none, as the server sends it. */
const PAST_MONTH = (() => {
    const [year, mon] = MONTH.split('-').map(Number);
    return mon === 1 ? `${year - 1}-12` : `${year}-${String(mon - 1).padStart(2, '0')}`;
})();
const PAST_PAYOUT = { ...RSO_PAYOUT, month: PAST_MONTH, rows: [{ ...nimra, what_if: { ...nimra.what_if, running: false } }, plain] };
const STAFF_PAYOUT = { ...SAMPLE.staff_payout, computed_at: COMPUTED_AT };
const EMPTY = (staffClass) => ({ month: MONTH, scheme: { status: 'draft' }, locked: false, staff_class: staffClass, grandTotal: 0, rows: [], finalized: false, computed_at: COMPUTED_AT });

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEETS = ['Report info', 'Payout', 'Diamond', 'Antique - PJWS', 'Kitty', 'Kitty on bill', 'Scoring', 'What you could get'];
const STAFF_SHEETS = ['Report info', 'Payout', 'Sale', 'Diamond', 'Antique - PJWS', 'Kitty', 'Scoring', 'What you could get'];
const POSSIBLE_BLANK = 'Blank possibility columns: not worked out for that person.';
const POSSIBLE_OVER = 'This month is over, so there are no possibility columns.';
const NOTE = 'Figures use today\'s sales. Special tags and Kitty on bill are paid as shown.';
const NOT_WORKED = 'Not worked out for this person.';
const MONTH_OVER = 'This month is over, so there is nothing more to reach.';
const NBSP = new RegExp(String.fromCharCode(160), 'g');
const BOM = String.fromCharCode(0xfeff);
const words = (text) => String(text ?? '').replace(NBSP, ' ').replace(/\s+/g, ' ').trim();
const inr = (value) => `₹${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

/* What the page must read for the sample (round 2's words, the engine's figures). */
const NIMRA_DIAMOND = {
    value: 'Your Diamond sale: ₹5,43,017',
    now: 'You get 0.25% now (store sale below 80%, so 1 slab down)',
    head: ['Slab', 'On this sale', 'Note'],
    rows: [['0.2%', '₹1,086', ''], ['0.25%', '₹1,358', '← you get this now'], ['0.3%', '₹1,629', '← if store sale reaches 80%'], ['0.35%', '₹1,901', '(top slab)']],
    /* ₹8,686 is 0.3% of ₹28,95,492: the extra reaches the 0.35% slab, store sale below 80% keeps it one down. */
    next: 'Next slab: sell ₹23,52,475 more Diamond → Diamond pays ₹8,686 at 0.3% (store sale below 80%, so 1 slab down)',
};
const NIMRA_ANTIQUE = {
    value: 'Your Antique / PJWS sale: ₹57,39,261',
    now: 'You get 0.2% now (store sale below 80%, so 1 slab down)',
    head: ['Slab', 'On this sale', 'Note'],
    rows: [['0.15%', '₹8,609', ''], ['0.2%', '₹11,479', '← you get this now'], ['0.25%', '₹14,348', '← if store sale reaches 80%'], ['0.3%', '₹17,218', '(top slab)']],
    next: 'Next slab: sell ₹78,56,232 more Antique / PJWS → Antique / PJWS pays ₹33,989 at 0.25% (store sale below 80%, so 1 slab down)',
};
const NIMRA_KITTY = {
    caption: 'P3 · 21–31 Oct · running · Final Value so far ₹0',
    head: ['Slab', 'On this Kitty', 'Note', 'Add more Kitty', 'Then P3 pays'],
    rows: [['3%', '₹0', '← you get this now', '', ''], ['5%', '₹0', '', '₹20,500', '₹615'], ['8.5%', '₹0', '', '₹41,000', '₹2,050'], ['10%', '₹0', '(top slab)', '₹61,500', '₹5,228']],
    lines: ['Collection is below 75%, so P3 pays 1 slab down.', 'P1 and P2 are over, so more Kitty does not change them.', 'If collection reaches 75%, P1 and P2 also go up.'],
};
const NIMRA_BOX = [
    ['Now', '', '₹36,071', ''],
    ['If store sale reaches 80%', 'MMK needs ₹99,55,570 more sale.', '₹39,212', '(+₹3,141)'],
    ['If collection reaches 75%', 'You need ₹75,000 more collection. P1 and P2 also go up: collection is checked on the whole month.', '₹40,136', '(+₹4,065)'],
    ['If both are met', '', '₹43,277', '(+₹7,206)'],
    ['If every head reaches its top slab', '', '₹46,418', '(+₹10,347)'],
    ['If score reaches 101% (payout 110%)', '', '₹39,678', '(+₹3,607)'],
    ['If score reaches 125% (payout 120%)', '', '₹43,285', '(+₹7,214)'],
    ['Top slab everywhere + best score', '', '₹55,702', '(+₹19,631)'],
];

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
            if (!staffClass) return route.fulfill({ json: address.searchParams.get('month') === PAST_MONTH ? PAST_PAYOUT : rsoPayout });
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
    const boxOf = (panel, name) => panel.getByRole('group', { name: `What ${name} could get`, exact: true });
    /* A table's rows as the reader sees them, cell by cell (generated ::before words are not text). */
    const tableRows = (table) => table.locator('tbody tr').evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent.replace(/\s+/g, ' ').trim())));
    const headTexts = (table) => table.locator('thead th').evaluateAll((cells) => cells.map((cell) => cell.textContent.replace(/\s+/g, ' ').trim()));
    /* One month-level head's what-if: { value, now, head, rows, next }. */
    const monthWhatIf = async (card) => {
        const block = card.locator('.tva-whatif');
        const lines = (await block.locator(':scope > .tva-whatif__line').allTextContents()).map(words);
        const table = block.locator('.tva-whatif__table');
        return { value: lines[0], now: lines[1], head: await headTexts(table), rows: await tableRows(table), next: lines[2] ?? '' };
    };
    const cycleWhatIf = async (card) => {
        const block = card.locator('.tva-whatif');
        const table = block.locator('.tva-whatif__table--cycle');
        return {
            caption: words(await table.locator('caption').textContent()),
            head: await headTexts(table),
            rows: await tableRows(table),
            lines: (await block.locator(':scope > .tva-whatif__line').allTextContents()).map(words),
        };
    };
    /* The box as [what, sub, incentive, gain] per row. */
    const boxRows = (box) => box.locator('tbody tr').evaluateAll((rows) => rows.map((row) => {
        const head = row.querySelector('th');
        const what = head.querySelector('.tva-couldget__what')?.textContent ?? head.textContent;
        const sub = head.querySelector('.tva-couldget__sub')?.textContent ?? '';
        const [amount, gain] = [...row.querySelectorAll('td')].map((cell) => cell.textContent);
        return [what, sub, amount, gain].map((text) => String(text ?? '').replace(/\s+/g, ' ').trim());
    }));
    const takeDownload = async (p, name, count) => {
        await p.waitForFunction((n) => (window.__sunaarDownloads || []).filter((entry) => entry.name && entry.b64 !== null).length >= n, count);
        const entry = (await p.evaluate(() => window.__sunaarDownloads.filter((item) => item.name))).at(-1);
        assert.equal(entry.name, name, 'the saved file name');
        report.downloads.push({ name: entry.name, type: entry.type, bytes: Buffer.from(entry.b64, 'base64').length });
        return { ...entry, bytes: Buffer.from(entry.b64, 'base64') };
    };
    /* A crop of one part of the page. The Shell scrolls inside .ax-screen-body, so, as phoneShot does, the viewport is
       made as tall as the page for the shot (a part below the fold is not cut off) and put back afterwards. */
    const cropShot = async (p, locator, file) => {
        const viewport = p.viewportSize();
        const extra = await p.evaluate(() => {
            const scroller = [...document.querySelectorAll('.ax-screen-body')].find((el) => el.scrollHeight > el.clientHeight + 1);
            return scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
        });
        if (extra > 0) await p.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + extra, 8000) });
        try {
            await locator.screenshot({ path: file, animations: 'disabled', timeout: 45000 });
        } finally {
            if (extra > 0) {
                await p.setViewportSize(viewport);
                await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            }
        }
    };
    const cardOf = (p, emp) => p.locator('.tva-rso-card').filter({ has: p.locator(`#payout-E-${emp}`) });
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
    await rowHead(page, '771').click();
    await boxOf(panel, nimra.name).waitFor();

    /* Round 1 is gone: no "Slab ladder" disclosure, no "If … had reached" line, no "If conditions met" card. */
    assert.equal(await page.getByRole('button', { name: 'Slab ladder' }).count(), 0);
    assert.equal(await page.locator('.tva-ladder, .tva-ifmet, .tva-mini__ifmet').count(), 0);
    assert.doesNotMatch(words(await panel.innerText()), /had reached|If reached|at Slab|If conditions met/);

    /* Diamond and Antique: the owner's approved design (13:15 IST), under each head's own lines. */
    const diamondCard = headCard(panel, 'Diamond');
    const diamond = await monthWhatIf(diamondCard);
    assert.deepEqual(diamond, NIMRA_DIAMOND);
    const diamondTable = diamondCard.locator('.tva-whatif__table');
    assert.equal(await diamondTable.locator('tbody tr.is-paid').count(), 1, 'one paid slab, bold');
    assert.deepEqual(await monthWhatIf(headCard(panel, 'Antique / PJWS')), NIMRA_ANTIQUE);
    /* The head's own lines stay above it, exactly as before (the gate note included). */
    assert.equal(words(await diamondCard.locator('.tva-mini__gates').innerText()), '▼ Store sale was below 80% → slab down');
    report.checks.push({ diamondAntique: 'pass' });

    /* Kitty: only the running P3 gets a table; P1 and P2 keep their period lines and are not touched by more Kitty. */
    const kittyCard = headCard(panel, 'Kitty');
    assert.equal(await kittyCard.locator('.tva-whatif__table').count(), 1, 'one table: the running cycle');
    assert.deepEqual(await cycleWhatIf(kittyCard), NIMRA_KITTY);
    assert.equal(await kittyCard.locator('.tva-mini__periods .tva-mini__prow').count(), 3, 'the P1 / P2 / P3 lines stay');
    report.checks.push({ kittyRunningCycle: 'pass' });

    /* Kitty on bill and a special pay get no what-if ("special tag jese mt krna"). */
    assert.equal(await headCard(panel, 'Kitty on bill').locator('.tva-whatif').count(), 0);

    /* "What you could get": after the heads, before scoring, every figure the person's scored incentive. */
    const box = boxOf(panel, nimra.name);
    const boxed = await boxRows(box);
    assert.deepEqual(boxed, NIMRA_BOX);
    assert.equal(words(await box.locator('.tva-mini__note').textContent()), NOTE);
    /* A gain is said in words; the colour only rides on top. */
    assert.ok(boxed.slice(1).every((row) => /^\(\+₹[\d,]+\)$/.test(row[3])));
    /* No line on the row says P1 / P2 "stay as they are" while the box says they go up. */
    assert.doesNotMatch(words(await panel.innerText()), /stay as they are/);
    const order = await panel.evaluate((node) => {
        const at = (selector) => [...node.querySelectorAll('*')].indexOf(node.querySelector(selector));
        return { grid: at('.tva-perf-grid'), box: at('.tva-couldget'), scoring: at('.tgx-score-block') };
    });
    assert.ok(order.grid >= 0 && order.box > order.grid && (order.scoring < 0 || order.scoring > order.box), `heads, then the box, then scoring: ${JSON.stringify(order)}`);
    report.checks.push({ couldGetBox: 'pass', lines: boxed.length });
    await cropShot(page, cardOf(page, '771'), path.join(output, 'payout-excel-what-if-1440-row.png'));

    /* A row without a what-if reads exactly as before: no slab table, no box. */
    await rowHead(page, '772').click();
    const plainPanel = panelOf(page, plain.name);
    await plainPanel.locator('.tva-mini').first().waitFor();
    assert.equal(await plainPanel.locator('.tva-whatif, .tva-couldget').count(), 0);
    await rowHead(page, '772').click();
    report.checks.push({ rowWithoutWhatIf: 'nothing extra' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways page scroll at 1440');
    await phoneShot(page, path.join(output, 'payout-excel-what-if-1440.png'));

    /* ── 2. The downloads ─────────────────────────────────────────────── */
    /* Open the bill-wise list, so each bill of the Kitty on bill sheet has its number on the panel. */
    await headCard(panel, 'Kitty on bill').getByRole('button', { name: 'Bill-wise list', exact: true }).click();
    await headCard(panel, 'Kitty on bill').locator('.tva-mini__periods').waitFor();
    const panelText = words(await panel.innerText());
    await clickAction(page, 'Download CSV');
    const csvFile = await takeDownload(page, `incentive-rso-${MONTH}.csv`, 1);
    await clickAction(page, 'Download Excel');
    const xlsxFile = await takeDownload(page, `incentive-rso-${MONTH}.xlsx`, 2);
    assert.equal(xlsxFile.type, XLSX_MIME);
    const csvText = csvFile.bytes.toString('utf8');
    const csv = csvText.startsWith(BOM) ? csvText.slice(1) : csvText;
    const [block, ...tableParts] = csv.split(/\r?\n\r?\n/);
    const table = tableParts.join('\n').split(/\r?\n/).filter(Boolean).map(parseCsvLine);
    const book = XLSX.read(xlsxFile.bytes, { type: 'buffer' });
    assert.deepEqual(book.SheetNames, SHEETS);
    const grid = (name, from = book) => XLSX.utils.sheet_to_json(from.Sheets[name], { header: 1, defval: null, raw: true, blankrows: true });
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
    assert.deepEqual(info.at(-1), ['Sheets', SHEETS.slice(1).join(' · ')]);
    report.checks.push({ payoutEqualsCsv: 'pass', reportInfoEqualsCsvBlock: 'pass' });

    /* Round 3 (owner 22-Oct-2026, 14:55: "Diamond, PJWS, Kitty ka alag alag sheet bna do … colon wise chaiye … target ach
       posibilty ke sath"; 15:00: "purani 2 sheet hata do"): one sheet per head, one row per person, one thing per column.
       Every figure is the panel's: the slab now, each "At" slab = the panel's slab table, "If store sale reaches 80%" the
       head then, the next slab = the panel's Next slab line, the slab it is paid at too. */
    const records = (name, from = book) => {
        const rows = grid(name, from).filter(filled);
        const at = rows.findIndex((row) => row[0] === 'Emp Code');
        return {
            top: rows.slice(0, at).map((row) => row.filter((cell) => cell !== null)),
            headers: rows[at],
            rows: rows.slice(at + 1).map((row) => Object.fromEntries(rows[at].map((header, index) => [header, row[index] ?? null]))),
        };
    };
    const ofEmp = (sheet, emp) => sheet.rows.filter((row) => row['Emp Code'] === emp);
    const diamondSheet = records('Diamond');
    /* 772 has no what-if (the self-check left it out): its possibility cells are blank, and the one top row says so. */
    assert.deepEqual(diamondSheet.top, [[POSSIBLE_BLANK]]);
    const [diamondRow] = ofEmp(diamondSheet, '771');
    assert.deepEqual([diamondRow['Showroom Diamond sale (₹)'], diamondRow['Showroom total sale (₹)'], diamondRow['Showroom share %'], diamondRow['Own sale (₹)'],
        diamondRow.Condition, diamondRow['Slab now'], diamondRow['Slab pay (₹)'], diamondRow['Diamond incentive (₹)']],
        [7287216, 94044430, 7.74, 543017, 'Store sale below 80% → 1 slab down', '0.25%', 1358, 1358]);
    assert.deepEqual(NIMRA_DIAMOND.rows.map(([rate]) => inr(diamondRow[`At ${rate} (₹)`])), NIMRA_DIAMOND.rows.map((row) => row[1]), 'Diamond: every slab = the panel');
    /* The panel marks 0.3% "← if store sale reaches 80%": Diamond then pays ₹1,629 (no tag bonus or special tags here). */
    assert.equal(inr(diamondRow['If store sale reaches 80% (₹)']), NIMRA_DIAMOND.rows.find((row) => row[2].startsWith('← if store sale'))[1]);
    assert.equal(NIMRA_DIAMOND.next, `Next slab: sell ${inr(diamondRow['Next slab: sell more (₹)'])} more Diamond → Diamond pays ${inr(diamondRow['Next slab: you get (₹)'])}`
        + ' at 0.3% (store sale below 80%, so 1 slab down)');
    assert.equal(diamondRow['Next slab: paid at'], '0.3% (1 slab down)');
    /* 772 on its own target: the figures, no possibility. */
    const [plainDiamond] = ofEmp(diamondSheet, '772');
    assert.deepEqual([plainDiamond['Target (₹)'], plainDiamond['Achieved (₹)'], plainDiamond['Ach %'], plainDiamond['Slab now'], plainDiamond['Diamond incentive (₹)']],
        [100000, 250000, 250, '2%', 5000]);
    assert.equal(Object.entries(plainDiamond).some(([header, cell]) => /^(At |If |Next slab)/.test(String(header)) && cell !== null), false);
    const [antiqueRow] = ofEmp(records('Antique - PJWS'), '771');
    assert.deepEqual(NIMRA_ANTIQUE.rows.map(([rate]) => inr(antiqueRow[`At ${rate} (₹)`])), NIMRA_ANTIQUE.rows.map((row) => row[1]), 'Antique: every slab = the panel');
    assert.equal(NIMRA_ANTIQUE.next, `Next slab: sell ${inr(antiqueRow['Next slab: sell more (₹)'])} more Antique / PJWS → Antique / PJWS pays `
        + `${inr(antiqueRow['Next slab: you get (₹)'])} at 0.25% (store sale below 80%, so 1 slab down)`);
    assert.equal(antiqueRow['Next slab: paid at'], '0.25% (1 slab down)');
    /* Kitty: P1 / P2 / P3 in their own columns; the running P3's next slab = the panel's first add / then row, at 3% while
       collection is below 75%; P1 and P2 are over and get no possibility (owner 13:35, "agar cycle nikl gya to usko mt cherdo"). */
    const kittySheet = records('Kitty');
    const [kittyRow] = ofEmp(kittySheet, '771');
    assert.deepEqual(['P1', 'P2', 'P3'].map((P) => [kittyRow[`${P} Final Value (₹)`], kittyRow[`${P} Slab`], kittyRow[`${P} Pays (₹)`]]),
        [[99000, '8.5%', 8415], [172000, '8.5%', 14620], [0, '3%', 0]]);
    assert.equal(kittyRow['Kitty incentive (₹)'], 8415 + 14620 + 0);
    assert.equal(kittyRow['If collection reaches 75% (₹)'], 23035 + (9900 - 8415) + (17200 - 14620));
    const firstThen = NIMRA_KITTY.rows.find((row) => row[4]);
    assert.deepEqual([inr(kittyRow['P3 next slab: add Kitty (₹)']), inr(kittyRow['P3 next slab: you get (₹)'])], [firstThen[3], firstThen[4]]);
    assert.equal(kittyRow['P3 next slab: paid at'], '3% (1 slab down)');
    assert.equal(kittySheet.headers.some((header) => /^P[12] next slab/.test(String(header))), false);
    /* Kitty on bill: one row per bill, each on the panel's bill-wise list; the shares add up to the head. */
    const bills = ofEmp(records('Kitty on bill'), '771');
    assert.equal(bills.length, nimra.heads.kitty_bill.list.length);
    for (const bill of bills) assert.ok(panelText.includes(String(bill['Bill no'])), `bill ${bill['Bill no']} is on the panel`);
    assert.equal(bills.reduce((sum, bill) => sum + bill['Your share (₹)'], 0), nimra.heads.kitty_bill.total);
    /* Scoring: score, payout %, base and final; the tiers above today = the box's score lines. */
    const [scoreRow] = ofEmp(records('Scoring'), '771');
    assert.deepEqual([scoreRow['Score %'], scoreRow['Payout %'], scoreRow['Base incentive (₹)'], scoreRow['Final incentive (₹)']], [95, 100, 36071, 36071]);
    assert.deepEqual(['If score reaches 101% (payout 110%) (₹)', 'If score reaches 125% (payout 120%) (₹)'].map((header) => inr(scoreRow[header])),
        boxed.filter((row) => row[0].startsWith('If score')).map((row) => row[2]));
    report.checks.push({ headSheetsEqualPanel: 'pass', sheets: book.SheetNames.length });

    /* What you could get: the note and the as-of day on top, then Now and one column per box line; the box's figures. */
    const could = grid('What you could get');
    assert.deepEqual([could[0][0], could[1][0]], [NOTE, 'As of 22 Oct 2026']);
    const CH = could.findIndex((row) => row[0] === 'Emp Code');
    assert.deepEqual(could[CH].filter((cell) => cell !== null), ['Emp Code', 'Name', 'Showroom', 'Now (₹)',
        'If store sale reaches 80% (₹)', 'If collection reaches 75% (₹)', 'If all conditions are met (₹)', 'If every head reaches its top slab (₹)',
        'If score reaches 101% (payout 110%) (₹)', 'If score reaches 125% (payout 120%) (₹)', 'Top slab everywhere + best score (₹)']);
    const couldNimra = could.slice(CH + 1).find((row) => row[0] === '771');
    assert.deepEqual(couldNimra.slice(0, 11), ['771', nimra.name, 'MMK', 36071, 39212, 40136, 43277, 46418, 39678, 43285, 55702]);
    assert.deepEqual(couldNimra.slice(3, 11).map(inr), boxed.map((row) => row[2]), 'the sheet = the box, line for line');
    const couldPlain = could.slice(CH + 1).find((row) => row[0] === '772');
    assert.deepEqual(couldPlain.filter((cell) => cell !== null), ['772', plain.name, 'MMK', NOT_WORKED]);

    report.checks.push({ couldGetSheetEqualsBox: 'pass' });
    fs.writeFileSync(path.join(output, `payout-excel-what-if-incentive-rso-${MONTH}.xlsx`), xlsxFile.bytes);

    /* ── 3. Showroom Manager tab: flat ₹ Sale slabs, the 80% marker ───── */
    await page.getByRole('tab', { name: 'Showroom Manager', exact: true }).click();
    await rowHead(page, '901').waitFor();
    await rowHead(page, '901').click();
    const staffRow = STAFF_PAYOUT.rows[0];
    const staffPanel = panelOf(page, staffRow.name);
    await boxOf(staffPanel, staffRow.name).waitFor();
    assert.deepEqual(await monthWhatIf(headCard(staffPanel, 'Sale')), {
        value: 'MMK sale: ₹75,00,000',
        now: 'You get ₹1,000 now',
        head: ['Slab', 'On the store\'s sale', 'Note'],
        rows: [['₹1,000', '₹1,000', '← you get this now'], ['₹2,500', '₹2,500', '← if store sale reaches 80%'], ['₹5,000', '₹5,000', '(top slab)']],
        next: 'Next slab: MMK sells ₹5,00,000 more → Sale pays ₹2,500',
    });
    const staffDiamond = await monthWhatIf(headCard(staffPanel, 'Diamond'));
    assert.equal(staffDiamond.next, 'Next slab: MMK sells ₹83,334 more Diamond → Diamond pays ₹1,517 at 0.2% (store sale below 80%, so 1 slab down)');
    const staffAntique = await monthWhatIf(headCard(staffPanel, 'Antique / PJWS'));
    assert.deepEqual(staffAntique.rows, [['₹500', '₹500', '← you get this now'], ['₹1,500', '₹1,500', '← if store sale reaches 80% (top slab)']]);
    assert.equal(staffAntique.next, '');
    assert.deepEqual((await boxRows(boxOf(staffPanel, staffRow.name))).slice(0, 2), [
        ['Now', '', '₹5,675', ''], ['If store sale reaches 80%', 'MMK needs ₹5,00,000 more sale.', '₹8,850', '(+₹3,175)']]);
    await clickAction(page, 'Download Excel');
    const staffXlsx = await takeDownload(page, `incentive-store_manager-${MONTH}.xlsx`, 3);
    fs.writeFileSync(path.join(output, `payout-excel-what-if-incentive-store_manager-${MONTH}.xlsx`), staffXlsx.bytes);
    const staffBook = XLSX.read(staffXlsx.bytes, { type: 'buffer' });
    assert.deepEqual(staffBook.SheetNames, STAFF_SHEETS);
    /* Round 3: Sale, Diamond, Antique / PJWS and Kitty on their own sheets, the panel's figures: the flat ₹ Sale slabs named by
       their threshold, the next slab as the panel says it (and the slab it is paid at). */
    const [staffSale] = ofEmp(records('Sale', staffBook), '901');
    assert.deepEqual([staffSale['Slab now'], staffSale['At ≥ 0% (₹)'], staffSale['At ≥ 80% (₹)'], staffSale['At ≥ 100% (₹)'], staffSale['If store sale reaches 80% (₹)']],
        ['₹1,000', 1000, 2500, 5000, 2500]);
    assert.deepEqual([inr(staffSale['Next slab: store sells more (₹)']), staffSale['Next slab: paid at'], inr(staffSale['Next slab: you get (₹)'])],
        ['₹5,00,000', '₹2,500', '₹2,500']);
    const [staffDiamondRow] = ofEmp(records('Diamond', staffBook), '901');
    assert.equal(staffDiamond.next, `Next slab: MMK sells ${inr(staffDiamondRow['Next slab: store sells more Diamond (₹)'])} more Diamond → Diamond pays `
        + `${inr(staffDiamondRow['Next slab: you get (₹)'])} at 0.2% (store sale below 80%, so 1 slab down)`);
    assert.equal(staffDiamondRow['Next slab: paid at'], '0.2% (1 slab down)');
    assert.deepEqual(ofEmp(records('Kitty', staffBook), '901').map((row) => [row['Slab now'], row['Kitty incentive (₹)']]), [['1%', 3500]]);
    report.checks.push({ staffTab: 'pass' });

    /* ── 3b. A month that is over: no what-if on the page, the Excel says why ── */
    /* Owner 13:37 ("curnet opporchunaty ke base pr"): only the running month has something to reach. */
    await page.goto(`${base}/sales/incentive?month=${PAST_MONTH}`);
    await rowHead(page, '771').waitFor();
    await rowHead(page, '771').click();
    const pastPanel = panelOf(page, nimra.name);
    await headCard(pastPanel, 'Diamond').locator('.tva-mini__gates').waitFor();
    assert.equal(await page.locator('.tva-whatif, .tva-couldget').count(), 0, 'a month that is over: no slab table, no box');
    /* The head's own lines read exactly as on a running month. */
    assert.equal(words(await headCard(pastPanel, 'Diamond').locator('.tva-mini__gates').innerText()), '▼ Store sale was below 80% → slab down');
    assert.equal(await headCard(pastPanel, 'Kitty').locator('.tva-mini__periods .tva-mini__prow').count(), 3);
    assert.doesNotMatch(words(await pastPanel.innerText()), /What you could get|you get this now|Next slab|top slab|Add more Kitty|could get/);
    await clickAction(page, 'Download Excel');
    const pastXlsx = await takeDownload(page, `incentive-rso-${PAST_MONTH}.xlsx`, 1);
    fs.writeFileSync(path.join(output, `payout-excel-what-if-incentive-rso-${PAST_MONTH}.xlsx`), pastXlsx.bytes);
    const pastBook = XLSX.read(pastXlsx.bytes, { type: 'buffer' });
    assert.deepEqual(pastBook.SheetNames, SHEETS);
    const pastCould = grid('What you could get', pastBook).filter(filled).map((row) => row.filter((cell) => cell !== null));
    assert.equal(pastCould.length, 2, `What you could get: its header and one line: ${JSON.stringify(pastCould)}`);
    assert.deepEqual(pastCould[1], [MONTH_OVER], 'What you could get: the month-over line');
    /* Round 3: each head sheet keeps the month's figures, has no possibility column, and its one top row says why. */
    for (const name of ['Diamond', 'Antique - PJWS', 'Kitty', 'Scoring']) {
        const sheet = records(name, pastBook);
        assert.deepEqual(sheet.top, [[POSSIBLE_OVER]], `${name}: the one top row`);
        assert.equal(sheet.headers.some((header) => /^(At |If |Next slab|P\d next slab)/.test(String(header))), false, `${name}: no possibility column`);
    }
    assert.deepEqual(ofEmp(records('Diamond', pastBook), '771').map((row) => [row['Slab now'], row['Diamond incentive (₹)']]), [['0.25%', 1358]]);
    assert.equal(grid('Payout', pastBook).filter(filled).length, 3, 'the Payout sheet still has both RSOs');
    report.checks.push({ pastMonth: PAST_MONTH, page: 'no what-if', excel: MONTH_OVER });
    await page.context().close();

    /* ── 4. 360 / 375 / 390 / 430px: no sideways scroll; the month tables stay tables, the Kitty table stacks ── */
    ({ page } = await openContext(ADMIN, { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true }));
    await page.goto(url);
    await rowHead(page, '771').click();
    const phonePanel = panelOf(page, nimra.name);
    await boxOf(phonePanel, nimra.name).waitFor();
    await page.evaluate(async () => { await document.fonts.ready; return true; });
    const layout = (card) => card.locator('.tva-whatif__table').evaluate((tableNode) => {
        const card = tableNode.closest('.tva-mini').getBoundingClientRect();
        const box = tableNode.getBoundingClientRect();
        const head = tableNode.querySelector('thead').getBoundingClientRect();
        const rows = [...tableNode.querySelectorAll('tbody tr')];
        /* Where the figure's own text ends, not its cell: right-aligned amounts end at one edge. */
        const textRight = (cell) => { const range = document.createRange(); range.selectNodeContents(cell); return Math.round(range.getBoundingClientRect().right); };
        return {
            display: getComputedStyle(tableNode).display,
            inside: box.left >= card.left - 1 && box.right <= card.right + 1,
            headHidden: head.width <= 1 && head.height <= 1,
            rows: rows.map((row) => ({ display: getComputedStyle(row).display, height: Math.round(row.getBoundingClientRect().height) })),
            amountRights: rows.map((row) => textRight(row.querySelector('.tva-whatif__amount'))),
            markLefts: rows.map((row) => Math.round(row.querySelector('.tva-whatif__mark').getBoundingClientRect().left)),
        };
    });
    /* Owner's alignment rule: every slab row the same height, the amounts in one column, the markers after them, inside the card.
       Review 22-Oct-2026: at 360-375px the card's content is 246-261px; the phone rules keep Nimra's longest marker
       ("← if store sale reaches 80%", ~131px) on one line. Every phone width the owner's staff use, row open. */
    for (const width of [360, 375, 390, 430]) {
        await page.setViewportSize({ width, height: 812 });
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        for (const label of ['Diamond', 'Antique / PJWS']) {
            const info = await layout(headCard(phonePanel, label));
            report.checks.push({ width, phoneMonthTable: label, info });
            assert.equal(info.display, 'table', `${width} ${label}: the month-level table stays a table`);
            assert.equal(info.inside, true, `${width} ${label}: inside its card`);
            assert.ok(info.rows.every((row) => row.display === 'table-row'), `${width} ${label}: table rows`);
            assert.equal(new Set(info.rows.map((row) => row.height)).size, 1, `${width} ${label}: every slab row the same height (no marker wraps): ${JSON.stringify(info.rows)}`);
            assert.ok(Math.max(...info.amountRights) - Math.min(...info.amountRights) <= 1, `${width} ${label}: the amounts share one right edge: ${info.amountRights}`);
            assert.equal(new Set(info.markLefts).size, 1, `${width} ${label}: every marker starts at one left edge`);
        }
        const kittyInfo = await layout(headCard(phonePanel, 'Kitty'));
        report.checks.push({ width, phoneKittyTable: kittyInfo });
        assert.equal(kittyInfo.headHidden, true, `${width}: the stacked table's column heads stay for screen readers only`);
        assert.ok(kittyInfo.rows.every((row) => row.display === 'flex'), `${width}: each slab of the running cycle is one stacked line`);
        assert.equal(kittyInfo.inside, true, `${width}: the stacked table stays inside its card`);
        const sideways = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth,
            body: [...document.querySelectorAll('.ax-screen-body')].map((el) => el.scrollWidth - el.clientWidth) }));
        assert.ok(sideways.doc <= sideways.vw && sideways.body.every((extra) => extra <= 0), `no sideways page scroll at ${width}: ${JSON.stringify(sideways)}`);
        if (width === 375) await phoneShot(page, path.join(output, 'payout-excel-what-if-375.png'));
        if (width === 390) {
            await phoneShot(page, path.join(output, 'payout-excel-what-if-390.png'));
            /* The opened page is very tall on a phone: the card, and Diamond, Kitty and the box on their own. */
            await cropShot(page, cardOf(page, '771'), path.join(output, 'payout-excel-what-if-390-row.png'));
            await cropShot(page, headCard(phonePanel, 'Diamond'), path.join(output, 'payout-excel-what-if-390-diamond.png'));
            await cropShot(page, headCard(phonePanel, 'Kitty'), path.join(output, 'payout-excel-what-if-390-kitty.png'));
            await cropShot(page, boxOf(phonePanel, nimra.name), path.join(output, 'payout-excel-what-if-390-box.png'));
        }
    }
    await page.setViewportSize({ width: 375, height: 812 });
    /* On a phone the downloads sit behind "More actions"; the Excel still builds. */
    await clickAction(page, 'Download Excel');
    const phoneXlsx = await takeDownload(page, `incentive-rso-${MONTH}.xlsx`, 1);
    assert.deepEqual(XLSX.read(phoneXlsx.bytes, { type: 'buffer' }).SheetNames, SHEETS);
    report.checks.push({ widths: [360, 375, 390, 430], monthTables: 'one line per slab', kitty: 'stacked', overflow: 'none' });
    await page.context().close();

    /* ── 5. An RSO login: its own row, with its tables and box ─────────── */
    session = RSO;
    rsoPayout = OWN_PAYOUT;
    ({ page } = await openContext(RSO, { viewport: { width: 1440, height: 900 } }));
    await page.goto(url);
    await rowHead(page, '771').waitFor();
    assert.equal(await page.locator('.tva-perf-head--rso').count(), 1, 'only its own row');
    assert.deepEqual((await page.getByRole('tab').allInnerTexts()).map(words), ['RSO']);
    await rowHead(page, '771').click();
    const ownPanel = panelOf(page, nimra.name);
    await boxOf(ownPanel, nimra.name).waitFor();
    assert.deepEqual(await monthWhatIf(headCard(ownPanel, 'Diamond')), NIMRA_DIAMOND, 'the RSO reads the same table as the admin');
    assert.deepEqual(await cycleWhatIf(headCard(ownPanel, 'Kitty')), NIMRA_KITTY);
    assert.deepEqual(await boxRows(boxOf(ownPanel, nimra.name)), NIMRA_BOX);
    await clickAction(page, 'Download Excel');
    const ownXlsx = await takeDownload(page, `incentive-rso-${MONTH}.xlsx`, 1);
    const ownBook = XLSX.read(ownXlsx.bytes, { type: 'buffer' });
    assert.equal(grid('Report info', ownBook).find((row) => row[0] === 'Scope')?.[1], 'Your own payout');
    const ownDiamond = records('Diamond', ownBook);
    assert.deepEqual(ownDiamond.rows.map((row) => row['Emp Code']), ['771'], 'its own row only');
    assert.equal(ownDiamond.headers.filter((header) => String(header).startsWith('At ')).length, NIMRA_DIAMOND.rows.length, 'every Diamond slab');
    await phoneShot(page, path.join(output, 'payout-excel-what-if-rso-login-1440.png'));
    report.checks.push({ rsoLogin: 'own row, tables, box and Excel' });
    await page.context().close();
    session = ADMIN;
    rsoPayout = RSO_PAYOUT;

    /* A page open before midnight receives the new cycle at its IST opening.
       Keep the same row expanded while the source goes from pending to observed. */
    for (const opening of [2, 3]) {
        const startDay = opening === 2 ? '11' : '21';
        const midnight = Date.parse(`2026-11-${startDay}T00:00:00+05:30`);
        const cyclePayout = (state) => {
            const periods = nimra.heads.kitty.periods.map((sample) => {
                const bounds = { no: sample.no, target: sample.target, days: 10,
                    from: sample.from.replace('-10-', '-11-'), to: `2026-11-${sample.no * 10}` };
                if (sample.no > opening || (sample.no === opening && state === 'before')) return { ...bounds, not_started: true };
                if (sample.no === opening && state === 'pending') return { ...bounds, sync_pending: true };
                return { ...sample, ...bounds };
            });
            const reported = periods.filter(p => !p.sync_pending && !p.not_started);
            const sum = (key) => reported.reduce((amount, p) => amount + p[key], 0);
            const total = sum('total'), actual = sum('actual');
            const kitty = { ...nimra.heads.kitty, periods, total, actual, net_value: sum('net_value'),
                achievement_pct: round2(actual * 100 / nimra.heads.kitty.target), periods_pending: state === 'pending' };
            return { month: '2026-11', finalized: false, grandTotal: total,
                rows: [{ ...plain, rso_key: nimra.rso_key, emp_code: nimra.emp_code, name: nimra.name,
                    branch_code: nimra.branch_code, base_incentive: total, total, heads: { kitty } }] };
        };
        for (const theme of ['light', 'dark', 'ai']) {
            const probe = await openContext(ADMIN, { viewport: { width: 360, height: 800 }, timezoneId: 'UTC' });
            await probe.context.addInitScript((value) => localStorage.setItem('sunaar-theme', value), theme);
            const view = probe.page;
            await view.clock.install({ time: new Date(midnight - 120_000) });
            rsoPayout = cyclePayout('before');
            await view.goto(`${base}/sales/incentive?month=2026-11`);
            await rowHead(view, '771').click();
            const card = headCard(panelOf(view, nimra.name), 'Kitty');
            const periods = card.locator('.tva-mini__prow');
            const current = periods.nth(opening - 1);
            await current.getByText(/starts/i).waitFor();
            const earlier = await periods.allTextContents();
            rsoPayout = cyclePayout('pending');
            await view.clock.fastForward(120_001);
            await current.getByText('Sync pending', { exact: true }).waitFor();
            assert.deepEqual((await periods.allTextContents()).slice(0, opening - 1), earlier.slice(0, opening - 1));
            assert.doesNotMatch(await current.innerText(), /₹0\b/);
            for (const width of [360, 390, 430, 768, 905, 1024, 1240, 1280, 1440]) {
                await view.setViewportSize({ width, height: 800 });
                assert.ok(await current.isVisible(), `P${opening} at ${width}px in ${theme}`);
                assert.equal(await view.locator('[data-theme]').first().getAttribute('data-theme'), theme);
                assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
                    `P${opening} caused horizontal overflow at ${width}px in ${theme}`);
                if (opening === 3 && theme === 'light' && (width === 360 || width === 1240)) {
                    await cropShot(view, card, path.join(output, `payout-kitty-p3-pending-${width}.png`));
                }
            }
            rsoPayout = cyclePayout('ready');
            await view.clock.fastForward(600_001);
            await current.getByText('Sync pending', { exact: true }).waitFor({ state: 'detached' });
            assert.match(await current.innerText(), new RegExp(inr(nimra.heads.kitty.periods[opening - 1].total)));
            await probe.context.close();
        }
        report.checks.push({ opens: `2026-11-${startDay} IST`, period: opening, states: ['upcoming', 'pending', 'observed'] });
    }
    rsoPayout = RSO_PAYOUT;

    /* ── 6. Phone probe at 360 / 390 / 430 with the row open ─────────── */
    report.phoneLayout = [];
    await phoneSweep(browser, {
        name: 'payout-excel-what-if', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, ADMIN); await phoneContext.addInitScript(recordDownloads); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [{ label: 'row open, what-if shown', open: async (phone) => {
            await phone.goto(url);
            await rowHead(phone, '771').click();
            await boxOf(panelOf(phone, nimra.name), nimra.name).waitFor();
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
