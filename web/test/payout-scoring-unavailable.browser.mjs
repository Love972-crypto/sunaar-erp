/* GAP-02 (page half) — when the scorecard cannot be READ, the incentive payout
 * page must say so where the money is read, not only inside an expanded row,
 * and Finalize must be out of reach.
 *
 * The engine used to swallow a thrown scoring read and hand the page the full
 * un-scored rupees, which looked exactly like a normal payout; pressing
 * Finalize then froze that inflated figure as the month's official snapshot.
 * The engine now sends `scoring_unavailable` with a null grand total and null
 * row totals, and this fixture holds the page to showing it:
 *   - an alert above the fold naming the month and the pre-scoring total,
 *   - "Scorecard could not be read - no payable figure" beside the grand
 *     total, which itself reads "-" and never a rupee amount,
 *   - every row's amount "-", never its pre-scoring figure,
 *   - not one "₹0" anywhere on the panel: the "Incentive by showroom" card
 *     used to read "2 showrooms · ₹0 of ₹0 grand total" with a ₹0 bar per
 *     showroom, and the count KPI "0 of 2 paid", beside a grand total that
 *     correctly read "-",
 *   - "Finalize & Save" disabled,
 *   - the exported CSV's report block saying the scorecard could not be read
 *     and that its blank Total column and pre-scoring head columns must not be
 *     paid from,
 *   - the expanded row saying the pre-scoring figure is NOT the amount to pay,
 *   - and none of that on an ordinary payout, so the guard is conditional.
 * Writes: only POST /api/events/ticket (the realtime stream) is answered; any
 * other write fails the run.
 *
 * Run from the repo root against a local Vite server started with
 * SUNAAR_QA_FIXTURE=1:
 *   SUNAAR_QA_NODE_MODULES=<dir containing playwright> SUNAAR_QA_BASE=http://127.0.0.1:5501 \
 *   node web/test/payout-scoring-unavailable.browser.mjs */
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import { prettyMonth as prettyMonthOf } from '../src/utils/numberFormat.js';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'payout-scoring-unavailable-failure.png');
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const prettyMonth = prettyMonthOf(month);   // the page's own formatter, so the copy can never drift
const url = `${base}/sales/incentive?month=${month}`;
const BRANCHES = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };

/* What the engine sends when computeRsoScoring THREW: no payable figure
   anywhere, the pre-scoring rupees kept under their own name. */
const UNAVAILABLE = {
    month, scheme: { status: 'draft' }, locked: false, finalized: false,
    grandTotal: null, scoring_unavailable: true, base_grand_total: 6200,
    computed_at: '2026-09-16T04:18:00.000Z',
    rows: [
        { rso_key: 'E:QA-1', emp_code: 'QA-1', name: 'Synthetic QA-1', branch_id: 1, branch_code: 'QA1',
          total: null, base_incentive: 5000, scoring_unavailable: true, scoring: { unavailable: true },
          heads: { diamond: { target: 100000, actual: 250000, achievement_pct: 250, total: 5000 } } },
        { rso_key: 'E:QA-2', emp_code: 'QA-2', name: 'Synthetic QA-2', branch_id: 2, branch_code: 'QA2',
          total: null, base_incentive: 1200, scoring_unavailable: true, scoring: { unavailable: true },
          heads: { diamond: { target: 100000, actual: 60000, achievement_pct: 60, total: 1200 } } },
    ],
};
/* The same month once the scorecard reads again: an ordinary scored payout. */
const SCORED = {
    month, scheme: { status: 'draft' }, locked: false, finalized: false,
    grandTotal: 5580, computed_at: '2026-09-16T04:18:00.000Z',
    rows: [
        { rso_key: 'E:QA-1', emp_code: 'QA-1', name: 'Synthetic QA-1', branch_id: 1, branch_code: 'QA1',
          total: 4500, base_incentive: 5000, payout_pct: 90,
          scoring: { total_score_pct: 100, payout_pct: 90, params: [
              { param_key: 'reference', label: 'Reference', section: 2, weightage: 100, target: 10, actual: 10, ach_pct: 100, score: 100, source: 'manual' }] },
          heads: { diamond: { target: 100000, actual: 250000, achievement_pct: 250, total: 5000 } } },
        { rso_key: 'E:QA-2', emp_code: 'QA-2', name: 'Synthetic QA-2', branch_id: 2, branch_code: 'QA2',
          total: 1080, base_incentive: 1200, payout_pct: 90,
          scoring: { total_score_pct: 100, payout_pct: 90, params: [
              { param_key: 'reference', label: 'Reference', section: 2, weightage: 100, target: 10, actual: 10, ach_pct: 100, score: 100, source: 'manual' }] },
          heads: { diamond: { target: 100000, actual: 60000, achievement_pct: 60, total: 1200 } } },
    ],
};

const report = { fixtureOnly: true, checks: [], unexpectedWrites: [], pageErrors: [] };
let payout = UNAVAILABLE;
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript((session) => {
        localStorage.setItem('sunaar.token', 'synthetic-payout-token');
        localStorage.setItem('sunaar.user', JSON.stringify(session));
    }, user);
    /* The page downloads its CSV from a Blob and revokes the object URL in the
       same tick, which races Chrome's own fetch of it. Read the exact string
       the page hands the browser instead, by recording every Blob it turns into
       a download URL. Nothing else on this page makes an object URL. */
    await context.addInitScript(() => {
        const create = URL.createObjectURL.bind(URL);
        window.__sunaarCsv = [];
        URL.createObjectURL = (blob) => {
            try { blob.text().then((text) => window.__sunaarCsv.push(text), () => {}); } catch { /* not a Blob */ }
            return create(blob);
        };
    });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const address = new URL(request.url());
        if (!address.pathname.startsWith('/api/')) return address.origin === new URL(base).origin ? route.continue() : route.abort();
        if (address.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        /* The one write a read-only page makes: the realtime stream ticket. */
        const live = answerLiveEvents(route);
        if (live) return live;
        if (request.method() !== 'GET') {
            report.unexpectedWrites.push(`${request.method()} ${address.pathname}`);
            return route.fulfill({ status: 500, json: { message: 'Unexpected write in the payout fixture.' } });
        }
        if (address.pathname === '/api/targets/branches') return route.fulfill({ json: BRANCHES });
        if (address.pathname === '/api/targets/incentive-payout') return route.fulfill({ json: payout });
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated data unavailable' } });
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const finalize = () => page.getByRole('button', { name: 'Finalize & Save', exact: true });
    const grandCard = () => page.locator('.tgx-kpis .kpi').first();

    for (const width of [390, 1440]) {
        payout = UNAVAILABLE;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(url);

        /* 1. An alert where the money is read, not only inside a row. */
        const banner = page.getByRole('alert').filter({ hasText: 'The scorecard could not be read' });
        await banner.waitFor();
        const bannerText = (await banner.innerText()).replace(/\s+/g, ' ');
        assert.match(bannerText, new RegExp(`no RSO incentive figure can be shown or saved for ${prettyMonth}`));
        assert.match(bannerText, /pre-scoring figures \(₹6,200 in total\)/);
        assert.match(bannerText, /they are not what is payable/);
        assert.match(bannerText, /Finalizing is blocked/);

        /* 2. Beside the grand total, which is NOT a number. */
        const grand = (await grandCard().innerText()).replace(/\s+/g, ' ');
        assert.match(grand, /Scorecard could not be read — no payable figure/);
        assert.equal(/₹[\d,]+/.test(grand), false, `the grand total shows no rupee figure at ${width}: ${grand}`);

        /* 3. Finalize is out of reach while the scorecard cannot be read. */
        assert.equal(await finalize().isDisabled(), true, `Finalize is disabled at ${width}`);

        /* 4. No row is shown at its pre-scoring amount. */
        const pills = await page.locator('.tva-perf-head--rso .tva-perf-metric .tva-pill').allInnerTexts();
        assert.deepEqual(pills.map((text) => text.trim()), ['—', '—'], `row amounts at ${width}`);
        assert.equal(await page.locator('.tva-rso-card').getByText('₹5,000', { exact: false }).count(), 0,
            'the un-scored figure is never shown as a payout amount');

        /* 4b. And no figure anywhere else reads ₹0. A showroom at "₹0 · 0%" beside
           a "-" grand total is missing data shown as zero, and it contradicts the
           banner two cards above. The showroom breakdown is hidden in this state
           for the same reason "Incentive by head" already was, and the count KPI
           says "-" rather than claiming nobody was paid. */
        const panelText = (await page.locator('#payout-panel').innerText()).replace(/\s+/g, ' ');
        assert.equal(/₹\s?0(?![\d,.])/.test(panelText), false,
            `no ₹0 anywhere while the payable figure is unknown at ${width}: ${panelText.slice(0, 400)}`);
        for (const card of ['Incentive by showroom', 'Incentive by head']) {
            assert.equal(await page.locator('.sov-card__title', { hasText: card }).count(), 0,
                `"${card}" is hidden while every row total is unknown at ${width}`);
        }
        assert.equal((await page.locator('.tgx-kpis .kpi').filter({ hasText: 'RSO paid' }).locator('.kpi__value').innerText()).trim(), '—',
            `nobody is known to be paid or unpaid at ${width}`);

        /* 5. The expanded row explains, and says the figure is not payable. */
        await page.locator('.tva-perf-head--rso', { hasText: 'QA-1' }).click();
        const detail = page.locator('.tgx-score-empty').first();
        await detail.waitFor();
        const detailText = (await detail.innerText()).replace(/\s+/g, ' ');
        assert.match(detailText, /Scorecard could not be read/);
        assert.match(detailText, /Before scoring this row came to ₹5,000 — that is not the amount to pay/);

        /* 5b. The file carries the same fact as the page. Without the note an
           export of this month reads as an ordinary payout: a blank Incentive
           Total column beside per-head rupees, with nothing to say why. */
        await page.evaluate(() => { window.__sunaarCsv = []; });
        const csvButton = page.getByRole('button', { name: 'Download CSV', exact: true });
        /* Secondary actions sit behind "More actions" on a phone. */
        if (!(await csvButton.isVisible())) await page.getByRole('button', { name: 'More actions', exact: true }).click();
        await csvButton.click();
        await page.waitForFunction(() => (window.__sunaarCsv || []).length > 0);
        const csv = (await page.evaluate(() => window.__sunaarCsv[0])).replace(/^﻿/, '');
        assert.match(csv, /# Coverage,"?2 RSOs · grand total —"?/,
            `the CSV coverage line carries no grand total at ${width}`);
        assert.match(csv, /# Scorecard,"Could not be read, so there is no payable figure for this month\./,
            `the CSV report block names the unreadable scorecard at ${width}`);
        assert.match(csv, /Do not pay from this file\./);
        /* Never a 0 in the Total column: toReportCsv leaves a missing figure blank. */
        const dataLines = csv.split(/\r?\n/).filter((line) => /^"?QA-\d/.test(line));
        assert.equal(dataLines.length, 2, `two payout rows in the CSV at ${width}`);
        for (const line of dataLines) assert.match(line, /,\s*$/, `the Incentive Total column is blank, never 0: ${line}`);

        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal page scroll at ${width}`);
        await page.screenshot({ path: path.join(output, `payout-scoring-unavailable-${width}.png`) });

        /* 6. Conditional: an ordinary scored payout shows none of it. */
        payout = SCORED;
        await page.reload();
        await page.getByText('₹5,580', { exact: false }).first().waitFor();
        assert.equal(await page.getByRole('alert').filter({ hasText: 'The scorecard could not be read' }).count(), 0,
            `no alert on an ordinary payout at ${width}`);
        assert.equal(await finalize().isDisabled(), false, `Finalize is usable on an ordinary payout at ${width}`);
        const scoredGrand = (await grandCard().innerText()).replace(/\s+/g, ' ');
        assert.match(scoredGrand, /₹5,580/);
        assert.equal(/Scorecard could not be read/.test(scoredGrand), false);
        /* The breakdown and the count are hidden only while the figures are
           unknown: on a scored payout both are back, with real figures. */
        assert.equal(await page.locator('.sov-card__title', { hasText: 'Incentive by showroom' }).count(), 1,
            `the showroom breakdown is back on an ordinary payout at ${width}`);
        const scoredPanel = (await page.locator('#payout-panel').innerText()).replace(/\s+/g, ' ');
        assert.match(scoredPanel, /of ₹5,580 grand total/i, `the showroom card names the real grand total at ${width}`);
        assert.equal((await page.locator('.tgx-kpis .kpi').filter({ hasText: 'RSO paid' }).locator('.kpi__value').innerText()).trim(), '2',
            `the paid count is a real number on an ordinary payout at ${width}`);

        report.checks.push({ width, alertBesideGrandTotal: 'pass', grandTotalNotANumber: 'pass', finalizeBlocked: 'pass',
            rowsNotPaidAtBaseIncentive: 'pass', noRupeeZeroAnywhere: 'pass', breakdownCardsHidden: 'pass', paidCountNotClaimed: 'pass',
            expandedRowExplains: 'pass', exportSaysScorecardUnreadable: 'pass', scoredPayoutUnaffected: 'pass', overflow: 'none' });
    }

    assert.deepEqual(report.unexpectedWrites, [], 'a read-only payout page writes nothing but the stream ticket');
    assert.ok(liveEventsStats.tickets > 0, 'the realtime stream ticket was requested');
    assert.deepEqual(report.pageErrors, [], 'no page errors');
    report.liveEvents = { tickets: liveEventsStats.tickets, streams: liveEventsStats.streams };
    const fs = await import('node:fs/promises');
    await fs.writeFile(path.join(output, 'payout-scoring-unavailable.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
} catch (error) {
    if (page) await page.screenshot({ path: path.join(output, 'payout-scoring-unavailable-failure.png') }).catch(() => {});
    console.error(error);
    process.exitCode = 1;
} finally {
    await browser.close();
}
