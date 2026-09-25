/* U165 (CLEANUP-R1-G7) — Set RSO Targets: hiding an RSO from, or restoring
   one to, the "no target set" alert is recorded with a reason.

   Covers the page wiring end to end: Mark inactive and Restore both open the
   reason dialog (never window.confirm); Confirm stays disabled until the
   reason has 3 characters and the field is capped at the server's 500; the
   POST /targets/rso-status body carries { rso_key, is_active, rso_name,
   reason }; a 422 REASON_REQUIRED keeps the dialog open with the server's
   message on the reason field and the typed reason kept; Cancel sends
   nothing. The backend contract itself is covered by
   backend/test/targetsAuthorization.test.js and targetsAuditTrail.test.js.

   Every /api call is intercepted with synthetic data; nothing reaches a real
   service. The POST /targets/rso-status mock enforces the backend contract
   (setRsoStatus in backend/src/services/targets.service.js): rso_key text,
   is_active boolean, a reason of 3-500 characters (else 422 REASON_REQUIRED
   / REASON_TOO_LONG). The only other write allowed is the realtime ticket
   POST (helpers/liveEvents.mjs); any other write fails the run.

   Run from the repo root against a local fixture-mode Vite server
   (SUNAAR_QA_FIXTURE=1, checked before the browser starts):
     SUNAAR_QA_BASE=http://127.0.0.1:5438 node web/test/rso-status-reason.browser.mjs
   Playwright comes from SUNAAR_QA_NODE_MODULES when set, else web/node_modules.
   Evidence (JSON + screenshots) goes through helpers/evidenceDir.mjs
   (SUNAAR_QA_EVIDENCE_DIR, else the canonical evidence folder). */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';

const require = createRequire(import.meta.url);
const { chromium } = process.env.SUNAAR_QA_NODE_MODULES
    ? require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'))
    : require('playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'rso-status-failure.png');
await assertFixtureServer(base);
await fs.mkdir(output, { recursive: true });

const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };
const STATUS = 'POST /targets/rso-status';

const fresh = () => ({
    active: [{ rso_key: 'E:QA-900', name: 'Synthetic Untargeted', branch_codes: ['QA1'], value: 5000, kitty: 0 }],
    inactive: [{ rso_key: 'E:QA-901', name: 'Synthetic Dismissed', branch_codes: ['QA1'], value: 1200, kitty: 0 }],
});

let db = fresh();
const writes = [];
const refuseReason = new Set();
const report = { fixtureOnly: true, month, checks: [], pageErrors: [], nativeDialogs: [], blockedExternal: [], overflow: [], routeErrors: [], unexpectedWrites: [] };
let flowStart = 0;
const beginFlow = () => { db = fresh(); refuseReason.clear(); flowStart = writes.length; };
const flowWrites = (signature) => writes.slice(flowStart).filter((write) => write.signature === signature);
const count = (signature) => flowWrites(signature).length;
const lastWrite = (signature) => flowWrites(signature).at(-1);

const refuse = (status, code, message) => ({ status, body: { message, code } });
/* requireChangeReason (targets.service.js): 3-500 characters after trimming.
   refuseReason answers the next call with one synthetic refusal, so the page
   has to show a server message it did not write itself. */
const checkStatus = (body) => {
    if (refuseReason.delete(STATUS)) return refuse(422, 'REASON_REQUIRED', 'Synthetic reason refusal.');
    if (typeof body?.rso_key !== 'string' || !body.rso_key.trim()) return refuse(400, 'INVALID_INPUT', 'rso_key required.');
    if (typeof body.is_active !== 'boolean') return refuse(400, 'INVALID_INPUT', 'is_active must be true or false.');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const action = body.is_active ? 'restore this RSO to the alert' : 'mark this RSO inactive';
    if (reason.length < 3) return refuse(422, 'REASON_REQUIRED', `Give a reason to ${action} (at least 3 characters).`);
    if (reason.length > 500) return refuse(422, 'REASON_TOO_LONG', 'Keep the reason within 500 characters.');
    return null;
};

const page1 = (rows) => ({ rows, total: rows.length, page: 1, perPage: 15, pages: 1 });

const handleRoute = async (route) => {
    const request = route.request();
    const address = new URL(request.url());
    if (!address.pathname.startsWith('/api/')) {
        if (address.origin === new URL(base).origin) return route.continue();
        report.blockedExternal.push(address.origin);
        return route.abort();
    }
    /* The shell's realtime ticket POST (and its stream) is not a page write. */
    const live = answerLiveEvents(route);
    if (live) return live;
    const endpoint = address.pathname.slice(4);
    const method = request.method();
    const signature = `${method} ${endpoint}`;
    const fulfill = (payload, status) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });
    if (endpoint === '/auth/me') return fulfill({ user: sessionUser }, 200);
    let body = null;
    let write = null;
    if (method !== 'GET') {
        try { body = request.postDataJSON(); } catch { body = null; }
        write = { signature, body, status: null };
        writes.push(write);
        if (signature !== STATUS) report.unexpectedWrites.push(signature);
    }
    const json = (payload, status = 200) => { if (write) { write.status = status; write.response = payload; } return fulfill(payload, status); };
    const params = address.searchParams;
    switch (signature) {
        case 'GET /targets/branches': return json([{ id: 1, code: 'QA1', name: 'Synthetic One' }]);
        case 'GET /targets/rso': return json({ scheme: { status: 'draft' }, total: 0, page: 1, perPage: 15, pages: 1, rows: [] });
        case 'GET /targets/rso-missing': return json(page1([]));
        case 'GET /targets/rso-untargeted': return json(page1(params.get('status') === 'inactive' ? db.inactive : db.active));
        case STATUS: {
            const refused = checkStatus(body);
            if (refused) return json(refused.body, refused.status);
            const [from, to] = body.is_active ? ['inactive', 'active'] : ['active', 'inactive'];
            const row = db[from].find((item) => item.rso_key === body.rso_key);
            if (row) { db[from] = db[from].filter((item) => item !== row); db[to] = [...db[to], row]; }
            return json({ rso_key: body.rso_key, is_active: body.is_active, changed: Boolean(row) });
        }
        default: return json({ message: 'Synthetic unrelated data unavailable' }, 503);
    }
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext();
    const seedSession = (user) => {
        localStorage.setItem('sunaar.token', 'synthetic-rso-status-token');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    };
    const answer = async (route) => {
        try { await handleRoute(route); } catch (error) {
            report.routeErrors.push(`${route.request().method()} ${route.request().url()}: ${error.message}`);
        }
    };
    await context.addInitScript(seedSession, sessionUser);
    await context.route('**/*', answer);

    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    page.on('dialog', (dialog) => { report.nativeDialogs.push(dialog.type()); dialog.dismiss().catch(() => {}); });

    const button = (name) => page.getByRole('button', { name, exact: true });
    const dialog = () => page.getByRole('alertdialog');
    const dialogButton = (label) => dialog().getByRole('button', { name: label, exact: true });
    const reasonField = () => dialog().getByLabel(/^Reason \(required\)/);
    const alertCard = () => page.locator('.tva-alert--info');
    /* Queue rows are RecordList cards (title = name, meta = "emp · showrooms");
       the row actions sit in the card body, so open the card first. */
    const rowCard = (emp) => alertCard().locator('.ax-list-card').filter({ hasText: `${emp} ·` });
    const rowAction = async (name, emp, label) => {
        const card = rowCard(emp);
        assert.equal((await card.locator('.ax-list-title').innerText()).trim(), name, `${emp} card names ${name}`);
        if ((await card.getAttribute('data-open')) !== 'true') await card.locator('button.ax-list-head').click();
        return card.getByRole('button', { name: label, exact: true });
    };
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    const recordOverflow = async (label) => { if (!(await noOverflow())) report.overflow.push(label); };
    const openDialog = async (pattern) => {
        await dialog().waitFor();
        assert.match(await dialog().innerText(), pattern);
    };

    /* Confirm is disabled without a reason and with 2 characters; the field
       is capped at 500. Leaves the dialog open with `reason` typed. */
    const typeReason = async (confirm, reason, label) => {
        assert.equal(await dialogButton(confirm).isDisabled(), true, `${label}: confirm usable without a reason`);
        await reasonField().fill('no');
        assert.equal(await dialogButton(confirm).isDisabled(), true, `${label}: confirm usable with a 2-character reason`);
        assert.equal(await reasonField().getAttribute('maxlength'), '500', `${label}: reason not capped at the server's 500 characters`);
        await reasonField().fill(reason);
        assert.equal(await dialogButton(confirm).isDisabled(), false, `${label}: confirm still disabled with a valid reason`);
    };

    /* A server refusal of the reason: the dialog stays open, the message sits
       on the reason field (role=alert, aria-invalid, aria-describedby), the
       typed reason is kept and nothing moved. */
    const refusedStaysOpen = async (confirm, reason, width, label) => {
        refuseReason.add(STATUS);
        const before = count(STATUS);
        await dialogButton(confirm).click();
        const message = dialog().getByRole('alert').filter({ hasText: 'Synthetic reason refusal.' });
        await message.waitFor();
        assert.equal(count(STATUS) - before, 1, `${label}: expected one refused ${STATUS}`);
        assert.equal(lastWrite(STATUS).status, 422, `${label}: the refusal was not a 422`);
        assert.equal(await dialog().count(), 1, `${label}: the dialog closed on a refused reason`);
        assert.equal(await reasonField().inputValue(), reason, `${label}: a refused reason was lost`);
        assert.equal(await reasonField().getAttribute('aria-invalid'), 'true', `${label}: the reason field is not marked invalid`);
        const messageId = await message.getAttribute('id');
        assert.ok(messageId && (await reasonField().getAttribute('aria-describedby') || '').split(/\s+/).includes(messageId),
            `${label}: the refusal is not tied to the reason field`);
        await page.screenshot({ path: path.join(output, `rso-status-${label.replace(/\s+/g, '-')}-refused-${width}.png`) });
    };

    const confirmOnce = async (confirm, label) => {
        const before = count(STATUS);
        await dialogButton(confirm).click();
        await dialog().waitFor({ state: 'detached' });
        assert.equal(count(STATUS) - before, 1, `${label}: expected one ${STATUS}`);
        assert.equal(lastWrite(STATUS).status, 200, `${label}: ${STATUS} was refused by the API contract: ${JSON.stringify(lastWrite(STATUS).response)}`);
    };

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        beginFlow();
        await page.goto(`${base}/targets/set/rso?month=${month}`);
        /* A cold dev server compiles the lazy route on first use, so the first load may take longer. */
        await alertCard().getByRole('heading', { name: '1 RSO with sales/kitty this month but no target set' }).waitFor({ timeout: 90000 });
        await alertCard().getByRole('button', { name: 'Show', exact: true }).click();

        /* ── Mark inactive: Cancel sends nothing ── */
        await (await rowAction('Synthetic Untargeted', 'QA-900', 'Mark inactive')).click();
        await openDialog(/Mark Synthetic Untargeted \(QA-900\) inactive\?/);
        await dialogButton('Cancel').click();
        await dialog().waitFor({ state: 'detached' });
        assert.equal(count(STATUS), 0, 'mark inactive: Cancel still sent a request');

        /* ── Mark inactive: a refused reason stays on the field; then it is recorded ── */
        const hideReason = 'Synthetic RSO left the showroom';
        await (await rowAction('Synthetic Untargeted', 'QA-900', 'Mark inactive')).click();
        await openDialog(/Mark Synthetic Untargeted \(QA-900\) inactive\?/);
        await typeReason('Mark inactive', hideReason, 'mark inactive');
        await refusedStaysOpen('Mark inactive', hideReason, width, 'mark inactive');
        assert.deepEqual(db.active.map((row) => row.rso_key), ['E:QA-900'], 'mark inactive: a refused request changed the alert');
        await confirmOnce('Mark inactive', 'mark inactive');
        assert.deepEqual(lastWrite(STATUS).body, { rso_key: 'E:QA-900', is_active: false, rso_name: 'Synthetic Untargeted', reason: hideReason },
            'mark inactive: the request did not carry the reason');
        await alertCard().getByRole('heading', { name: '2 RSOs dismissed (no target)' }).waitFor();
        await rowCard('QA-900').getByRole('button', { name: 'Mark inactive', exact: true }).waitFor({ state: 'detached' });
        await recordOverflow(`after mark inactive ${width}`);

        /* ── Restore: Cancel sends nothing; a refused reason stays; then it is recorded ── */
        await button('Show 2 inactive').click();
        const before = count(STATUS);
        await (await rowAction('Synthetic Dismissed', 'QA-901', 'Restore')).click();
        await openDialog(/Restore Synthetic Dismissed \(QA-901\) to the alert\?/);
        await dialogButton('Cancel').click();
        await dialog().waitFor({ state: 'detached' });
        assert.equal(count(STATUS), before, 'restore: Cancel still sent a request');

        const restoreReason = 'Synthetic RSO back from leave';
        await (await rowAction('Synthetic Dismissed', 'QA-901', 'Restore')).click();
        await openDialog(/Restore Synthetic Dismissed \(QA-901\) to the alert\?/);
        await typeReason('Restore', restoreReason, 'restore');
        await refusedStaysOpen('Restore', restoreReason, width, 'restore');
        assert.deepEqual(db.inactive.map((row) => row.rso_key), ['E:QA-901', 'E:QA-900'], 'restore: a refused request changed the lists');
        await confirmOnce('Restore', 'restore');
        assert.deepEqual(lastWrite(STATUS).body, { rso_key: 'E:QA-901', is_active: true, rso_name: 'Synthetic Dismissed', reason: restoreReason },
            'restore: the request did not carry the reason');
        await alertCard().getByRole('heading', { name: '1 RSO with sales/kitty this month but no target set' }).waitFor();
        await rowCard('QA-901').getByRole('button', { name: 'Mark inactive', exact: true }).waitFor({ state: 'attached' });
        await page.screenshot({ path: path.join(output, `rso-status-restored-${width}.png`) });
        await recordOverflow(`after restore ${width}`);

        assert.equal(count(STATUS), 4, 'expected two refused and two recorded status requests');
        report.checks.push({ width, markInactiveCancel: 'pass', markInactiveReasonRequired: 'pass', markInactiveRefusalOnField: 'pass', markInactiveBodyReason: 'pass',
            restoreCancel: 'pass', restoreReasonRequired: 'pass', restoreRefusalOnField: 'pass', restoreBodyReason: 'pass' });
    }

    /* Phone layout (owner 24-Sep-2026): the RSO alert queue opened, and its
       Mark inactive reason dialog, on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    const phoneQueue = async (phone) => {
        beginFlow();
        await phone.goto(`${base}/targets/set/rso?month=${month}`);
        const card = phone.locator('.tva-alert--info');
        await card.getByRole('heading', { name: '1 RSO with sales/kitty this month but no target set' }).waitFor({ timeout: 90000 });
        await card.getByRole('button', { name: 'Show', exact: true }).click();
        const row = card.locator('.ax-list-card').filter({ hasText: 'QA-900 ·' });
        await row.locator('button.ax-list-head').click();
        await row.getByRole('button', { name: 'Mark inactive', exact: true }).waitFor();
        return row;
    };
    await phoneSweep(browser, {
        name: 'rso-status-reason', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, sessionUser); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [
            { label: 'alert queue', open: phoneQueue },
            { label: 'reason dialog', checks: ['overflow', 'edges', 'rows', 'touch'], open: async (phone) => {
                const row = await phoneQueue(phone);
                await row.getByRole('button', { name: 'Mark inactive', exact: true }).click();
                await phone.getByRole('alertdialog').getByLabel(/^Reason \(required\)/).waitFor();
            } },
        ],
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    assert.deepEqual(report.nativeDialogs, [], 'a native dialog fired');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.routeErrors, [], 'a mock route failed');
    assert.deepEqual(report.unexpectedWrites, [], 'the page sent a write other than the RSO status change');
    assert.deepEqual(report.overflow, [], 'the page scrolls sideways');
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        await page.screenshot({ path: path.join(output, 'rso-status-failure.png') }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'rso-status-reason-browser.json'), JSON.stringify({ ...report, writes: writes.map((write) => `${write.signature} → ${write.status}`) }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks.length, overflow: report.overflow, pageErrors: report.pageErrors, nativeDialogs: report.nativeDialogs, routeErrors: report.routeErrors, evidence: output }, null, 2));
