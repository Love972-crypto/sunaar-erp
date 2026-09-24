/* Floor gate and the RSO strip. Every /api call is synthetic. No database.
 *
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     node web/test/floor.browser.mjs
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
evidenceDir();
await assertFixtureServer(base);

const greeter = { id: 9, role: 'greeter', account_type: 'employee', full_name: 'Gate', emp_code: 'G1', branch_ids: [7] };
const manager = { id: 8, role: 'manager', account_type: 'employee', full_name: 'Mina', emp_code: 'M1', branch_ids: [7, 8] };
const rso = { id: 1, role: 'user', account_type: 'employee', full_name: 'Geeta', emp_code: 'E3', branch_ids: [7] };

const showroom = (id, code, name) => ({ id, code, name });
const board = {
    branchId: 7,
    date: '2026-09-22',
    rosterMarked: true,
    lastVisitId: 10,
    giveEnabled: true,
    due: { id: 1, name: 'Farhan', empCode: 'E1' },
    receiver: { id: 2, name: 'Firoz', empCode: 'E2' },
    skipped: true,
    waiting: false,
    people: [
        { id: 1, name: 'Farhan', empCode: 'E1', present: false, blocked: false, openSince: null, walkingCount: 0, attending: null, waitingToken: 2 },
        { id: 2, name: 'Firoz', empCode: 'E2', present: true, blocked: false, openSince: null, walkingCount: 1, attending: null },
        { id: 3, name: 'Geeta', empCode: 'E3', present: true, blocked: true, openSince: '2026-09-21T08:30:00.000Z', walkingCount: 0, attending: { id: 10, token: 4, kind: 'walking', openedAt: '2026-09-22T04:00:00.000Z' } },
        { id: 4, name: 'Heena', empCode: 'E4', present: true, blocked: false, away: true, openSince: '2026-09-22T04:00:00.000Z', walkingCount: 0, attending: null },
        { id: 5, name: 'Jaya', empCode: 'E5', present: true, blocked: true, walkingCount: 0, attending: null, waitingToken: 11 },
        ...Array.from({ length: 23 }, (_, index) => ({
            id: 100 + index,
            name: index === 22 ? 'Zara Late' : `Extra ${String(index + 1).padStart(2, '0')}`,
            empCode: `X${index + 1}`,
            present: false,
            blocked: false,
            openSince: null,
            walkingCount: 0,
            attending: null,
        })),
    ],
    queue: [{ id: 13, token: 7, openedAt: '2026-09-22T06:00:00.000Z' }],
    visits: [
        {
            id: 9, token: 3, status: 'void', kind: 'walking', assignedName: 'Geeta',
            counts: false, empty: true, openedAt: '2026-09-22T03:00:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
        {
            id: 14, token: 8, status: 'attending', kind: 'walking', assignedName: 'Firoz',
            counts: true, empty: false, openedAt: '2026-09-22T07:00:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
        {
            id: 10, token: 4, status: 'attending', kind: 'walking', assignedName: 'Geeta', assignedId: 3,
            counts: true, empty: true, openedAt: '2026-09-22T04:00:00.000Z',
            closeReason: null, closedAt: null, closedByName: null, skippedName: 'Farhan',
            sendBackFromName: 'Geeta',
        },
        {
            id: 11, token: 5, status: 'attending', kind: 'personal', assignedName: 'Firoz',
            requestedName: 'Farhan', requestedPresent: false, consent: true,
            counts: false, empty: false, openedAt: '2026-09-22T05:00:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
        {
            id: 13, token: 7, status: 'waiting_gate', kind: 'walking', assignedName: null,
            sendBackFromName: 'Firoz', counts: false, empty: true, openedAt: '2026-09-22T06:00:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
        {
            id: 15, token: 9, status: 'attending', kind: 'walking', assignedName: 'Isha',
            counts: true, empty: true, openedAt: '2026-09-21T08:30:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
        {
            id: 12, token: 6, status: 'attending', kind: 'personal', assignedName: 'Heena',
            requestedName: 'Esha', requestedPresent: false, consent: false,
            counts: false, empty: true, openedAt: '2026-09-21T08:30:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
        {
            id: 16, token: 12, status: 'waiting_personal', kind: 'personal', requestedId: 3, requestedName: 'Geeta',
            assignedName: null, counts: false, empty: true, openedAt: '2026-09-22T05:30:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
        {
            id: 17, token: 13, status: 'closed', kind: 'personal', assignedName: 'Firoz',
            requestedName: 'Geeta', requestedPresent: true, consent: false,
            counts: false, empty: false, openedAt: '2026-09-22T07:30:00.000Z',
            closeReason: null, closedAt: null, closedByName: null,
        },
    ],
    notes: [{
        id: 1, customerName: 'Asha', customerMobile: '9812345678', requestedName: 'Farhan',
        recordedByName: 'Gate', recordedAt: '2026-09-22T05:00:00.000Z',
    }],
};
const mine = {
    branchId: 7,
    nextName: 'Firoz',
    present: true,
    ahead: 1,
    walkingCount: 2,
    inVisit: true,
    yours: { id: 11, token: 5, openedAt: '2026-09-22T06:00:00.000Z' },
    nextTurn: { id: 12, token: 6, openedAt: '2026-09-22T06:10:00.000Z' },
    gateNext: null,
    missed: [{ id: 13, token: 3, assignedName: 'Firoz' }],
    openVisit: {
        id: 11, token: 5, kind: 'walking', customerName: '', customerMobile: '',
        purchased: null, kittyEnrolled: null, source: '', sourceDetail: '',
    },
    askedHand: { name: 'Farhan', token: 4 },
};

const report = { gives: [], notes: [], closes: [], drafts: [], pageErrors: [], rsoCloseStarted: false, rsoClosed: false };
const browser = await chromium.launch({ channel: 'chrome', headless: true });

const openSession = async (sessionUser, showrooms, { failBoardOnce = false, failMeOnce = false, noShowroom = false, failMeAfterClose = false, mineBody = null } = {}) => {
    let boardFailuresLeft = failBoardOnce ? 2 : 0;
    let meFailuresLeft = failMeOnce ? 2 : 0;
    let meAfterCloseLeft = failMeAfterClose ? 1 : 0;
    const floorMine = mineBody || mine;
    const context = await browser.newContext();
    await context.addInitScript(({ user, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-floor-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, { user: sessionUser, origin: new URL(base).origin });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            return route.abort();
        }
        const live = answerLiveEvents(route);
        if (live) return live;
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: sessionUser } });
        if (url.pathname === '/api/floor/showrooms') return route.fulfill({ json: { showrooms } });
        if (url.pathname === '/api/floor/board') {
            if (boardFailuresLeft > 0) {
                boardFailuresLeft -= 1;
                return route.fulfill({ status: 500, json: { message: 'The floor could not be loaded. Try again.' } });
            }
            if (url.searchParams.get('branch_id') === '8') {
                return route.fulfill({ json: { ...board, branchId: 8, giveEnabled: false, receiver: null, skipped: false, waiting: true } });
            }
            return route.fulfill({ json: board });
        }
        if (url.pathname === '/api/floor/me') {
            if (noShowroom) {
                return route.fulfill({
                    json: {
                        branchId: null, rosterMarked: false, nextName: null, ahead: null,
                        walkingCount: 0, yours: null, nextTurn: null, gateNext: null,
                        missed: [], openVisit: null,
                    },
                });
            }
            if (meFailuresLeft > 0) {
                meFailuresLeft -= 1;
                return route.fulfill({ status: 500, json: { message: 'The floor could not be loaded. Try again.' } });
            }
            if (report.rsoClosed && meAfterCloseLeft > 0) {
                meAfterCloseLeft -= 1;
                return route.fulfill({ status: 500, json: { message: 'The floor could not be loaded. Try again.' } });
            }
            if (report.rsoClosed) {
                return route.fulfill({ json: { ...floorMine, inVisit: false, yours: null, openVisit: null, askedHand: null } });
            }
            return route.fulfill({ json: floorMine });
        }
        if (url.pathname === '/api/floor/draft' && request.method() === 'POST') {
            report.drafts.push(request.postDataJSON());
            await new Promise((resolve) => setTimeout(resolve, 800));
            if (report.rsoCloseStarted) {
                return route.fulfill({ status: 409, json: { message: 'That visit is not open.' } });
            }
            return route.fulfill({ json: { ok: true } });
        }
        if (url.pathname === '/api/floor/close' && request.method() === 'POST') {
            report.rsoCloseStarted = true;
            await new Promise((resolve) => setTimeout(resolve, 200));
            report.rsoClosed = true;
            return route.fulfill({ json: { ok: true } });
        }
        if (url.pathname === '/api/floor/give' && request.method() === 'POST') {
            report.gives.push(request.postDataJSON());
            await new Promise((resolve) => setTimeout(resolve, 250));
            return route.fulfill({ json: board });
        }
        if (url.pathname === '/api/floor/note' && request.method() === 'POST') {
            report.notes.push(request.postDataJSON());
            return route.fulfill({ json: board });
        }
        if (url.pathname === '/api/floor/exception-close' && request.method() === 'POST') {
            const body = request.postDataJSON();
            report.closes.push(body);
            return route.fulfill({
                json: {
                    ...board,
                    visits: board.visits.map((visit) => (visit.id === body.visit_id ? {
                        ...visit,
                        status: 'closed',
                        closeReason: body.reason,
                        closedByName: 'Mina',
                        closedAt: '2026-09-22T10:00:00.000Z',
                    } : visit)),
                },
            });
        }
        if (request.method() === 'GET') return route.fulfill({ json: { data: [] } });
        return route.fulfill({ status: 404, json: { message: 'Not in this fixture.' } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => report.pageErrors.push(`${sessionUser.role}: ${error.message}`));
    return { context, page };
};

try {
    const gate = await openSession(greeter, [showroom(7, 'TEST', 'Trading showroom')], { failBoardOnce: true });
    await gate.page.setViewportSize({ width: 1440, height: 900 });
    await gate.page.goto(`${base}/login`);
    await gate.page.waitForURL('**/floor');
    assert.equal(new URL(gate.page.url()).pathname, '/floor');
    await gate.page.getByRole('alert').filter({ hasText: 'The floor could not be loaded. Try again.' }).waitFor();
    const tryAgain = gate.page.getByRole('button', { name: 'Try again' });
    for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await gate.page.getByText('Farhan is not in. This walking goes to Firoz, token 7.').count()) break;
        if (!(await tryAgain.count())) break;
        await tryAgain.click({ timeout: 3000 }).catch(() => {});
    }
    await gate.page.getByText('Farhan is not in. This walking goes to Firoz, token 7.').waitFor({ timeout: 30000 });
    await gate.page.getByText(/This walking · token 7 · since/).waitFor();
    await gate.page.getByRole('button', { name: 'Give this walking' }).waitFor();
    assert.equal(await gate.page.locator('.ax-btn-primary').count(), 1);
    assert.equal(await gate.page.getByRole('button', { name: 'Close incomplete' }).count(), 0);
    await gate.page.getByRole('button', { name: 'Farhan is out' }).waitFor();
    await gate.page.getByRole('button', { name: 'Firoz is in' }).click();
    await gate.page.getByText('Save who is in before giving a walking.').waitFor();
    await gate.page.getByRole('button', { name: 'Farhan is out' }).click();
    await gate.page.getByText('Farhan is handed token 2.').waitFor();
    await gate.page.getByRole('button', { name: 'Farhan is in' }).click();
    await gate.page.getByText('Save who is in before sending this back.').waitFor();
    assert.equal(await gate.page.getByRole('button', { name: 'Send back token 4' }).isDisabled(), true);
    assert.equal(await gate.page.getByRole('button', { name: 'Give this walking' }).count(), 0);
    await gate.page.getByRole('button', { name: 'Firoz is out' }).click();
    await gate.page.getByRole('button', { name: 'Give this walking' }).waitFor();
    assert.equal(await gate.page.getByRole('button', { name: 'Geeta is in' }).isDisabled(), true);
    assert.equal(await gate.page.getByRole('button', { name: 'Heena is in' }).isDisabled(), true);
    await gate.page.getByText('Heena · E4 · 0 today · with a customer at another showroom').waitFor();
    await gate.page.getByRole('combobox', { name: 'RSO' }).click();
    await gate.page.getByRole('option', { name: 'Jaya' }).click();
    await gate.page.getByText('Token 11 is handed to them now. This customer waits behind.').waitFor();
    await gate.page.getByRole('combobox', { name: 'RSO' }).click();
    await gate.page.getByRole('option', { name: 'Geeta' }).click();
    await gate.page.getByText('Token 12 is already waiting. This customer waits behind.').waitFor();
    await gate.page.getByText('If they will not wait, they will see Firoz. Personal. The walking pointer stays.').waitFor();
    await gate.page.getByRole('combobox', { name: 'RSO' }).click();
    await gate.page.getByRole('option', { name: 'Firoz' }).click();
    await gate.page.getByText('They will see Firoz. Personal. The walking pointer stays.', { exact: true }).waitFor();
    await gate.page.getByText(/Heena · with a customer at another showroom · .+ · since/).waitFor();
    await gate.page.getByText(/Isha · token 9 · .+ · since/).waitFor();
    await gate.page.getByRole('button', { name: 'Send back token 4' }).waitFor();
    await gate.page.getByText('Geeta is handed token 12. Jaya is handed token 11. This customer goes to Firoz. The pointer moves there.').waitFor();
    await gate.page.getByText('Token 8 · walking · Firoz · form started').waitFor();
    assert.equal(await gate.page.getByRole('button', { name: 'Send back token 8' }).count(), 0);
    await gate.page.getByText('Token 4 · walking · Geeta · taken from Geeta · skipped Farhan').waitFor();
    await gate.page.getByText('Token 3 · sent back · was with Geeta').waitFor();
    await gate.page.getByText('Token 5 · asked for Farhan, customer did not wait · Firoz').waitFor();
    await gate.page.getByText(/Token 6 · asked for Esha, who is not in · Heena · open since/).waitFor();
    await gate.page.getByText('Token 13 · asked for Geeta · Firoz').waitFor();
    await gate.page.getByText('Token 7 · sent back, waiting at the gate · taken from Firoz').waitFor();
    await gate.page.getByText(/Geeta · E3 · 0 today · open since/).waitFor();
    await gate.page.getByText(/Asha · 9812345678 asked for Farhan and left/).waitFor();
    await gate.page.getByText('Firoz · E2 · 1 today').waitFor();
    assert.equal(await gate.page.getByRole('link', { name: 'Dashboard' }).count(), 0);
    assert.equal(await gate.page.getByRole('link', { name: 'My customer' }).count(), 0);
    await gate.page.getByRole('link', { name: 'Floor' }).waitFor();
    await gate.page.evaluate(() => {
        const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes('Give this walking'));
        button.click();
        button.click();
    });
    const giveDeadline = Date.now() + 3000;
    while (report.gives.length < 1 && Date.now() < giveDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(report.gives.length, 1);
    assert.equal(report.gives[0].branch_id, 7);
    await gate.page.getByRole('combobox', { name: 'RSO' }).click();
    await gate.page.getByRole('option', { name: 'Farhan' }).click();
    const left = gate.page.getByRole('button', { name: 'They left' });
    assert.equal(await left.isDisabled(), true);
    await gate.page.getByLabel('Customer name').fill('Meera');
    assert.equal(await left.isDisabled(), true);
    await gate.page.getByLabel('Mobile').fill('9876543210');
    assert.equal(await left.isDisabled(), true);
    await gate.page.getByText('That is a placeholder number, not a real mobile.').waitFor();
    await gate.page.getByLabel('Mobile').fill('9812345678');
    assert.equal(await left.isDisabled(), false);
    await left.click();
    assert.equal(report.notes.length, 1);
    await gate.page.waitForFunction(() => {
        const label = [...document.querySelectorAll('label')].find((item) => item.textContent.startsWith('Customer name'));
        const input = label ? document.getElementById(label.getAttribute('for')) : null;
        const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes('They left'));
        return input && input.value === '' && button && button.disabled;
    });
    assert.equal(report.notes[0].customer_name, 'Meera');
    assert.equal(report.notes[0].customer_mobile, '9812345678');
    assert.equal(report.notes[0].requested_employee_id, 1);

    await gate.page.setViewportSize({ width: 360, height: 780 });
    await gate.page.locator('.ax-actionbar').getByText('This walking goes to Firoz, token 7.').waitFor();
    const give = await gate.page.getByRole('button', { name: 'Give this walking' }).boundingBox();
    const sections = await gate.page.getByRole('navigation', { name: 'Sections' }).boundingBox();
    assert.ok(give, 'Give this walking is on the phone');
    assert.ok(sections, 'Phone navigation is on the floor');
    assert.ok(give.y + give.height > 700, `Give stays in the thumb zone, box ${JSON.stringify(give)}`);
    assert.ok(give.y + give.height <= sections.y + 1, `Give sits above the phone navigation, give ${JSON.stringify(give)} nav ${JSON.stringify(sections)}`);
    assert.ok(give.width > 300, `Give is full width on a phone, box ${JSON.stringify(give)}`);
    assert.ok(give.height >= 44, `Give is a phone target, box ${JSON.stringify(give)}`);
    const mobile = await gate.page.getByLabel('Mobile').boundingBox();
    assert.ok(mobile && mobile.height >= 44, `Mobile is a phone target, box ${JSON.stringify(mobile)}`);
    const out = await gate.page.getByRole('button', { name: 'Farhan is out' }).boundingBox();
    const inn = await gate.page.getByRole('button', { name: 'Firoz is in' }).boundingBox();
    assert.ok(out && out.width >= 44 && out.height >= 44, `Out is a phone target, box ${JSON.stringify(out)}`);
    assert.ok(inn && inn.width >= 44 && inn.height >= 44, `In is a phone target, box ${JSON.stringify(inn)}`);
    const overflow = await gate.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `The floor does not scroll sideways, overflow ${overflow}`);
    const longAsk = await gate.page.evaluate(() => {
        const button = [...document.querySelectorAll('.floor-board button')].find((item) => item.textContent.includes('They will see someone else'));
        if (!button) return { missing: true };
        const previous = button.textContent;
        const body = document.querySelector('.ax-screen-body');
        const shortOverflow = body.scrollWidth - body.clientWidth;
        button.textContent = 'This customer asked for Balasubramanian Krishnamurthy Iyer Nadar';
        const box = button.getBoundingClientRect();
        const result = {
            missing: false,
            shortOverflow,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            buttonRight: Math.round(box.right),
            buttonWidth: Math.round(box.width),
            view: window.innerWidth,
            buttonHeight: Math.round(box.height),
        };
        button.textContent = previous;
        return result;
    });
    assert.equal(longAsk.missing, false, 'The personal handoff is on the phone');
    assert.ok(longAsk.bodyOverflow <= 1, `A long asked-for name stays on the phone, overflow ${longAsk.bodyOverflow}, short ${longAsk.shortOverflow}, button ${longAsk.buttonWidth}`);
    assert.ok(longAsk.buttonRight <= longAsk.view + 1, `A long asked-for name stays inside the phone, right ${longAsk.buttonRight} view ${longAsk.view}`);
    assert.ok(longAsk.buttonHeight >= 44, `A long asked-for name stays a phone target, height ${longAsk.buttonHeight}`);
    const longNote = await gate.page.evaluate(() => {
        const note = [...document.querySelectorAll('.floor-board .floor-note')].find((item) => (
            !item.closest('.floor-give-notes, .floor-action') && item.textContent.includes('Asha')
        ));
        if (!note) return { missing: true };
        const previous = note.textContent;
        note.textContent = 'BalasubramanianKrishnamurthyIyerNadarSubramanianVenkateswaran asked for Farhan and left.';
        const body = document.querySelector('.ax-screen-body');
        const box = note.getBoundingClientRect();
        const result = {
            missing: false,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            noteRight: Math.round(box.right),
            view: window.innerWidth,
        };
        note.textContent = previous;
        return result;
    });
    assert.equal(longNote.missing, false, 'Today’s gate note is on the phone');
    assert.ok(longNote.bodyOverflow <= 1, `A long gate note stays on the phone, overflow ${longNote.bodyOverflow}`);
    assert.ok(longNote.noteRight <= longNote.view + 1, `A long gate note stays inside the phone, right ${longNote.noteRight} view ${longNote.view}`);
    const longRow = await gate.page.evaluate(() => {
        const span = [...document.querySelectorAll('.floor-board .floor-row > span')].find((item) => item.textContent.includes('Farhan'));
        if (!span) return { missing: true };
        const previous = span.textContent;
        span.textContent = 'BalasubramanianKrishnamurthyIyerNadarSubramanianVenkateswaran · E1 · 0 today';
        const body = document.querySelector('.ax-screen-body');
        const box = span.getBoundingClientRect();
        const result = {
            missing: false,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            spanOverflow: span.scrollWidth - span.clientWidth,
            spanRight: Math.round(box.right),
            view: window.innerWidth,
        };
        span.textContent = previous;
        return result;
    });
    assert.equal(longRow.missing, false, 'Who is in is on the phone');
    assert.ok(longRow.bodyOverflow <= 1 && longRow.spanOverflow <= 1, `A long present name stays on the phone, page ${longRow.bodyOverflow}, line ${longRow.spanOverflow}`);
    assert.ok(longRow.spanRight <= longRow.view + 1, `A long present name stays inside the phone, right ${longRow.spanRight} view ${longRow.view}`);
    await gate.page.getByRole('combobox', { name: 'RSO' }).click();
    const asked = await gate.page.getByRole('option', { name: 'Farhan' }).boundingBox();
    assert.ok(asked && asked.height >= 44, `Who they asked for is a phone target, box ${JSON.stringify(asked)}`);
    const longOption = await gate.page.evaluate(() => {
        const option = [...document.querySelectorAll('.ax-modal-sheet .ax-opt')].find((node) => node.textContent.includes('Farhan'));
        const label = option?.querySelector(':scope > span');
        if (!option || !label) return { missing: true };
        const previous = label.textContent;
        label.textContent = 'BalasubramanianKrishnamurthyIyerNadarSubramanianVenkateswaran';
        const body = document.querySelector('.ax-screen-body');
        const box = option.getBoundingClientRect();
        const result = {
            missing: false,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            optionOverflow: option.scrollWidth - option.clientWidth,
            labelOverflow: label.scrollWidth - label.clientWidth,
            optionRight: Math.round(box.right),
            optionHeight: Math.round(box.height),
            view: window.innerWidth,
        };
        label.textContent = previous;
        return result;
    });
    assert.equal(longOption.missing, false, 'The asked-for list is open');
    assert.ok(longOption.bodyOverflow <= 1 && longOption.optionOverflow <= 1 && longOption.labelOverflow <= 1, `A long asked-for name stays in the list, page ${longOption.bodyOverflow}, row ${longOption.optionOverflow}, name ${longOption.labelOverflow}`);
    assert.ok(longOption.optionRight <= longOption.view + 1, `A long asked-for name stays inside the phone list, right ${longOption.optionRight} view ${longOption.view}`);
    assert.ok(longOption.optionHeight >= 44, `A long asked-for name stays a phone target, height ${longOption.optionHeight}`);
    const search = await gate.page.getByRole('textbox', { name: 'Search options' }).boundingBox();
    assert.ok(search && search.height >= 44, `Search on the asked-for list is a phone target, box ${JSON.stringify(search)}`);
    const lateName = gate.page.getByRole('option', { name: 'Zara Late' });
    await lateName.scrollIntoViewIfNeeded();
    const late = await lateName.boundingBox();
    assert.ok(late && late.height >= 44 && late.y >= 0 && late.y + late.height <= 781, `The last asked-for name stays on the phone, box ${JSON.stringify(late)}`);
    const searchStays = await gate.page.getByRole('textbox', { name: 'Search options' }).boundingBox();
    const done = await gate.page.getByRole('button', { name: 'Done' }).boundingBox();
    assert.ok(searchStays && searchStays.y >= 0 && searchStays.y + searchStays.height <= 781, `Search stays on screen while the names move, box ${JSON.stringify(searchStays)}`);
    assert.ok(done && done.width >= 44 && done.height >= 44 && done.y >= 0 && done.y + done.height <= 781, `Done stays on screen while the names move, box ${JSON.stringify(done)}`);
    await gate.page.getByRole('option', { name: 'Farhan' }).click();
    await gate.page.getByRole('combobox', { name: 'RSO' }).waitFor();
    const longChosen = await gate.page.evaluate(() => {
        const value = document.querySelector('.floor-board .ax-select-value');
        const button = value?.closest('button');
        if (!value || !button) return { missing: true };
        const previous = value.textContent;
        value.textContent = 'BalasubramanianKrishnamurthyIyerNadarSubramanianVenkateswaran';
        const body = document.querySelector('.ax-screen-body');
        const box = button.getBoundingClientRect();
        const result = {
            missing: false,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            buttonRight: Math.round(box.right),
            view: window.innerWidth,
        };
        value.textContent = previous;
        return result;
    });
    assert.equal(longChosen.missing, false, 'The chosen name is on the phone');
    assert.ok(longChosen.bodyOverflow <= 1, `A long chosen name stays on the phone, overflow ${longChosen.bodyOverflow}`);
    assert.ok(longChosen.buttonRight <= longChosen.view + 1, `A long chosen name stays inside the phone, right ${longChosen.buttonRight} view ${longChosen.view}`);
    const piled = await gate.page.evaluate(() => {
        const notes = document.querySelector('.ax-actionbar .floor-give-notes');
        const note = notes.querySelector('.floor-note');
        for (let i = 0; i < 40; i += 1) {
            const extra = note.cloneNode(true);
            extra.textContent = `Passed name ${i} is still with a customer and is handed token ${i + 20}.`;
            notes.appendChild(extra);
        }
        return notes.scrollHeight > notes.clientHeight + 1;
    });
    assert.ok(piled, 'A long receiver line scrolls inside the phone bar');
    const piledGive = await gate.page.getByRole('button', { name: 'Give this walking' }).boundingBox();
    const piledNav = await gate.page.getByRole('navigation', { name: 'Sections' }).boundingBox();
    assert.ok(piledGive && piledNav && piledGive.height >= 44 && piledGive.width > 300 && piledGive.y >= 0 && piledGive.y + piledGive.height <= piledNav.y + 1, `Give stays above the navigation when the receiver line is long, give ${JSON.stringify(piledGive)} nav ${JSON.stringify(piledNav)}`);
    await gate.page.evaluate(() => {
        const notes = document.querySelector('.ax-actionbar .floor-give-notes');
        [...notes.querySelectorAll('.floor-note')].slice(1).forEach((node) => node.remove());
    });
    const lastNote = gate.page.getByText('Asha');
    await lastNote.scrollIntoViewIfNeeded();
    const noteBox = await lastNote.boundingBox();
    const actionBox = await gate.page.locator('.ax-actionbar').boundingBox();
    assert.ok(noteBox && actionBox && noteBox.y + noteBox.height <= actionBox.y + 1, `The last token sits above Give, note ${JSON.stringify(noteBox)} action ${JSON.stringify(actionBox)}`);
    const trail = await gate.page.evaluate(() => {
        const body = document.querySelector('.ax-screen-body');
        body.scrollTop = body.scrollHeight;
        const board = document.querySelector('.floor-board');
        const bar = document.querySelector('.ax-actionbar');
        return {
            gap: Math.round(bar.getBoundingClientRect().top - board.getBoundingClientRect().bottom),
            pad: getComputedStyle(body).paddingBottom,
        };
    });
    assert.ok(trail.gap >= 0 && trail.gap <= 32, `The phone list ends at the action bar, gap ${trail.gap}px, body padding ${trail.pad}`);
    await gate.page.setViewportSize({ width: 800, height: 780 });
    const widePhone = await gate.page.getByRole('button', { name: 'Give this walking' }).boundingBox();
    const wideNav = await gate.page.getByRole('navigation', { name: 'Sections' }).boundingBox();
    assert.ok(widePhone && wideNav, 'Give and the phone navigation stay on a wide phone');
    assert.ok(widePhone.y + widePhone.height > 700, `Give stays in the thumb zone on a wide phone, box ${JSON.stringify(widePhone)}`);
    assert.ok(widePhone.y + widePhone.height <= wideNav.y + 1, `Give sits above the phone navigation on a wide phone, give ${JSON.stringify(widePhone)} nav ${JSON.stringify(wideNav)}`);
    assert.ok(widePhone.width > 700, 'Give is full width on a wide phone');
    assert.ok(widePhone.height >= 44, `Give is a phone target on a wide phone, box ${JSON.stringify(widePhone)}`);
    const wideMobile = await gate.page.getByLabel('Mobile').boundingBox();
    assert.ok(wideMobile && wideMobile.height >= 44, `Mobile is a phone target on a wide phone, box ${JSON.stringify(wideMobile)}`);
    await gate.page.setViewportSize({ width: 905, height: 800 });
    await gate.page.locator('.floor-action').waitFor();
    const tabletGive = await gate.page.getByRole('button', { name: 'Give this walking' }).boundingBox();
    const tabletNav = await gate.page.locator('.ax-sidenav').boundingBox();
    const tabletFit = await gate.page.evaluate(() => {
        const app = document.querySelector('.ax-app');
        const body = document.querySelector('.ax-screen-body');
        const bottom = document.querySelector('.ax-bottomnav');
        return {
            appOverflow: app.scrollWidth - app.clientWidth,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            bottom: bottom ? getComputedStyle(bottom).display : 'missing',
        };
    });
    assert.ok(tabletGive && tabletGive.y >= 0 && tabletGive.y < 400, `Give stays with the board on a tablet, box ${JSON.stringify(tabletGive)}`);
    assert.ok(tabletNav && tabletGive.x >= tabletNav.x + tabletNav.width - 1, `Give stays clear of the side navigation, give ${JSON.stringify(tabletGive)} nav ${JSON.stringify(tabletNav)}`);
    assert.ok(tabletFit.appOverflow <= 1 && tabletFit.bodyOverflow <= 1, `The floor stays on the screen at 905, app ${tabletFit.appOverflow} body ${tabletFit.bodyOverflow}`);
    assert.ok(tabletFit.bottom === 'none' || tabletFit.bottom === 'missing', `The phone navigation is not on a tablet, ${tabletFit.bottom}`);
    await gate.page.setViewportSize({ width: 1240, height: 800 });
    await gate.page.evaluate(() => {
        window.scrollTo(0, 0);
        document.querySelectorAll('*').forEach((node) => {
            if (node.scrollTop) node.scrollTop = 0;
        });
    });
    const flow = await gate.page.locator('.floor-action').evaluate((node) => getComputedStyle(node).position);
    assert.equal(flow, 'sticky', 'Give stays with the receiver while the list scrolls');
    const giveTop = await gate.page.getByRole('button', { name: 'Give this walking' }).boundingBox();
    const whoIsIn = await gate.page.getByRole('heading', { name: 'Who is in' }).boundingBox();
    assert.ok(giveTop && whoIsIn && giveTop.y < whoIsIn.y, `Give names the receiver before the present list, give ${JSON.stringify(giveTop)} list ${JSON.stringify(whoIsIn)}`);
    await gate.page.getByText('Asha').scrollIntoViewIfNeeded();
    const deskGive = await gate.page.getByRole('button', { name: 'Give this walking' }).boundingBox();
    const deskNote = await gate.page.getByText('Asha').boundingBox();
    const deskAction = await gate.page.locator('.floor-action').boundingBox();
    const covered = deskNote && deskAction
        && deskNote.y < deskAction.y + deskAction.height
        && deskNote.y + deskNote.height > deskAction.y;
    assert.ok(deskGive && deskGive.y >= 0 && deskGive.y < 800, `Give stays on screen while today's notes are in view, box ${JSON.stringify(deskGive)}`);
    assert.ok(deskNote && !covered, `Today's note stays clear of Give on a desktop, note ${JSON.stringify(deskNote)} action ${JSON.stringify(deskAction)}`);
    await gate.page.getByRole('combobox', { name: 'RSO' }).click();
    const deskLate = gate.page.locator('.ax-pop').getByRole('option', { name: 'Zara Late' });
    await deskLate.scrollIntoViewIfNeeded();
    const deskLateBox = await deskLate.boundingBox();
    const deskPop = await gate.page.locator('.ax-pop').boundingBox();
    assert.ok(deskLateBox && deskPop && deskLateBox.y >= deskPop.y - 1 && deskLateBox.y + deskLateBox.height <= deskPop.y + deskPop.height + 1, `The last asked-for name can be chosen on a wide screen, option ${JSON.stringify(deskLateBox)} list ${JSON.stringify(deskPop)}`);
    const deskLong = await gate.page.evaluate(() => {
        const option = [...document.querySelectorAll('.ax-pop .ax-opt')].find((node) => node.textContent.includes('Farhan'));
        const label = option?.querySelector(':scope > span');
        if (!option || !label) return { missing: true };
        const previous = label.textContent;
        label.textContent = 'BalasubramanianKrishnamurthyIyerNadarSubramanianVenkateswaran';
        const body = document.querySelector('.ax-screen-body');
        const box = option.getBoundingClientRect();
        const result = {
            missing: false,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            optionRight: Math.round(box.right),
            view: window.innerWidth,
        };
        label.textContent = previous;
        return result;
    });
    assert.equal(deskLong.missing, false, 'The asked-for list is open on a wide screen');
    assert.ok(deskLong.bodyOverflow <= 1, `A long asked-for name stays on a wide screen, overflow ${deskLong.bodyOverflow}`);
    assert.ok(deskLong.optionRight <= deskLong.view + 1, `A long asked-for name stays inside a wide screen, right ${deskLong.optionRight} view ${deskLong.view}`);
    await gate.page.keyboard.press('Escape');
    await gate.page.goto(`${base}/dashboard`);
    await gate.page.getByText('No permission').waitFor();
    await gate.context.close();

    const desk = await openSession(manager, [showroom(7, 'TEST', 'Trading showroom'), showroom(8, 'TEST8', 'Second showroom')]);
    await desk.page.setViewportSize({ width: 360, height: 780 });
    await desk.page.goto(`${base}/floor`);
    await desk.page.getByRole('combobox', { name: 'Showroom' }).waitFor();
    await desk.page.getByText('Choose a showroom to open its floor.').waitFor();
    assert.equal(await desk.page.getByRole('button', { name: 'Give this walking' }).count(), 0, 'A phone with two showrooms waits for a choice');
    const showroomPick = await desk.page.getByRole('combobox', { name: 'Showroom' }).boundingBox();
    assert.ok(showroomPick && showroomPick.height >= 44 && showroomPick.width >= 44, `The showroom choice is a phone target, box ${JSON.stringify(showroomPick)}`);
    const showroomPage = await desk.page.evaluate(() => {
        const body = document.querySelector('.ax-screen-body');
        return body.scrollWidth - body.clientWidth;
    });
    assert.ok(showroomPage <= 1, `The showroom choice stays on the phone, overflow ${showroomPage}`);
    await desk.page.getByRole('combobox', { name: 'Showroom' }).click();
    const showroomOption = await desk.page.getByRole('option', { name: 'TEST · Trading showroom' }).boundingBox();
    assert.ok(showroomOption && showroomOption.height >= 44, `A showroom in the list is a phone target, box ${JSON.stringify(showroomOption)}`);
    await desk.page.getByRole('button', { name: 'Done' }).click();
    await desk.page.setViewportSize({ width: 1440, height: 900 });
    await desk.page.getByRole('combobox', { name: 'Showroom' }).waitFor();
    assert.equal(await desk.page.getByRole('button', { name: 'Give this walking' }).count(), 0);
    await desk.page.getByRole('combobox', { name: 'Showroom' }).click();
    await desk.page.getByRole('option', { name: 'TEST · Trading showroom' }).click();
    await desk.page.getByText('Choose a showroom to open its floor.').waitFor({ state: 'hidden' });
    await desk.page.getByRole('button', { name: 'Close incomplete token 4' }).waitFor();
    await desk.page.reload();
    await desk.page.getByRole('button', { name: 'Close incomplete token 4' }).waitFor();
    assert.equal(await desk.page.getByText('Choose a showroom to open its floor.').count(), 0, 'The chosen showroom stays on this browser');
    await desk.page.getByText('Closing token 4 still counts this walking. The pointer stays.').waitFor();
    await desk.page.getByRole('combobox', { name: 'RSO' }).click();
    await desk.page.getByRole('option', { name: 'Farhan' }).click();
    await desk.page.getByText('They will see Firoz. Personal. The walking pointer stays.').waitFor();
    await desk.page.getByLabel('Customer name').fill('Leela');
    await desk.page.getByRole('combobox', { name: 'Showroom' }).click();
    await desk.page.getByRole('option', { name: 'TEST8 · Second showroom' }).click();
    await desk.page.getByRole('button', { name: 'Close incomplete token 4' }).waitFor();
    assert.equal(await desk.page.getByLabel('Customer name').count(), 0);
    await desk.page.getByRole('combobox', { name: 'RSO' }).click();
    await desk.page.getByRole('option', { name: 'Farhan' }).click();
    await desk.page.getByText('No RSO is free to see them.').waitFor();
    await desk.page.getByText('This customer waits at the gate, behind token 7.').waitFor();
    assert.equal(await desk.page.getByRole('button', { name: 'They will see someone else' }).isDisabled(), true);
    await desk.page.getByRole('combobox', { name: 'Showroom' }).click();
    await desk.page.getByRole('option', { name: 'TEST · Trading showroom' }).click();
    await desk.page.getByRole('button', { name: 'Close incomplete token 4' }).waitFor();
    await desk.page.getByRole('button', { name: 'Close incomplete token 4' }).click();
    const recordWhy = desk.page.getByRole('button', { name: 'Close and record why' });
    assert.equal(await recordWhy.isDisabled(), true);
    await desk.page.getByLabel('Why token 4 is being closed').fill('Customer left before the details');
    assert.equal(await recordWhy.isDisabled(), false);
    await recordWhy.click();
    await desk.page.getByText(/Token 4 · walking · Geeta · taken from Geeta · skipped Farhan · Mina · Customer left before the details/).waitFor();
    assert.equal(await desk.page.getByLabel('Why token 4 is being closed').count(), 0);
    assert.equal(report.closes.length, 1);
    assert.equal(report.closes[0].visit_id, 10);
    assert.equal(report.closes[0].reason, 'Customer left before the details');
    await desk.context.close();

    const seller = await openSession(rso, [showroom(7, 'TEST', 'Trading showroom')], { failMeOnce: true });
    await seller.page.setViewportSize({ width: 1440, height: 900 });
    await seller.page.goto(`${base}/floor/mine`);
    await seller.page.getByRole('alert').filter({ hasText: 'The floor could not be loaded. Try again.' }).waitFor();
    assert.equal(await seller.page.getByText('You have no open customer.').count(), 0);
    const tryMine = seller.page.getByRole('button', { name: 'Try again' });
    await seller.page.setViewportSize({ width: 360, height: 780 });
    const stripRetry = await tryMine.boundingBox();
    assert.ok(stripRetry && stripRetry.height >= 44, `Try again on the walking strip is a phone target, box ${JSON.stringify(stripRetry)}`);
    await seller.page.setViewportSize({ width: 1440, height: 900 });
    for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await seller.page.getByText('You have received 2 walkings today.').count()) break;
        if (!(await tryMine.count())) break;
        await tryMine.click({ timeout: 3000 }).catch(() => {});
    }
    await seller.page.getByText('You have received 2 walkings today.').waitFor();
    await seller.page.getByText('You stay on the floor while this form is open.').waitFor();
    await seller.page.getByText('1 present name is ahead.').waitFor();
    await seller.page.getByText('This customer is yours. Token 5.').waitFor();
    await seller.page.getByText(/Next turn is yours\. Token 6/).waitFor();
    await seller.page.getByText('Closing this form hands token 6 to you.').waitFor();
    await seller.page.getByText('Closing this form hands token 4 to Farhan.').waitFor();
    await seller.page.getByText('Asked for you, customer did not wait. Token 3 is with Firoz.').waitFor();
    await seller.page.getByText('Walking. This is set at the gate.').waitFor();
    const closeForm = seller.page.getByRole('button', { name: 'Close this customer' });
    assert.equal(await closeForm.isDisabled(), true);
    await seller.page.getByLabel('Customer name').fill('Asha');
    await seller.page.getByLabel('Mobile').fill('9876543210');
    await seller.page.getByRole('button', { name: 'Purchased' }).click();
    await seller.page.getByRole('button', { name: 'Kitty', exact: true }).click();
    await seller.page.getByRole('combobox', { name: 'Source' }).click();
    await seller.page.getByRole('option', { name: 'Gate', exact: true }).click();
    assert.equal(await closeForm.isDisabled(), true);
    await seller.page.getByLabel('Mobile').fill('9812345678');
    assert.equal(await closeForm.isDisabled(), false);
    await seller.page.getByRole('combobox', { name: 'Source' }).click();
    await seller.page.getByRole('option', { name: 'Other', exact: true }).click();
    assert.equal(await closeForm.isDisabled(), true);
    await seller.page.getByLabel('Where they came from').fill('Wedding fair');
    assert.equal(await closeForm.isDisabled(), false);
    const draftsBeforeClose = report.drafts.length;
    assert.equal(await seller.page.getByRole('button', { name: 'Give this walking' }).count(), 0);
    assert.equal(await seller.page.getByRole('combobox', { name: 'Walking' }).count(), 0);
    await seller.page.setViewportSize({ width: 1100, height: 800 });
    await seller.page.getByRole('status', { name: '3 floor notices' }).waitFor();
    await seller.page.setViewportSize({ width: 360, height: 780 });
    await seller.page.getByRole('navigation', { name: 'Sections' }).getByRole('status', { name: '3 floor notices' }).waitFor();
    const phoneClose = await seller.page.locator('.ax-actionbar').getByRole('button', { name: 'Close this customer' }).boundingBox();
    const closeNav = await seller.page.getByRole('navigation', { name: 'Sections' }).boundingBox();
    assert.ok(phoneClose && closeNav && phoneClose.height >= 44 && phoneClose.width > 300 && phoneClose.y >= 0 && phoneClose.y + phoneClose.height > 700 && phoneClose.y + phoneClose.height <= closeNav.y + 1, `Close stays in the thumb zone, close ${JSON.stringify(phoneClose)} nav ${JSON.stringify(closeNav)}`);
    const phoneNav = seller.page.getByRole('navigation', { name: 'Sections' });
    assert.equal(await phoneNav.getByRole('button', { name: 'Stock', exact: true }).count(), 0, 'An RSO phone does not offer Stock');
    await phoneNav.getByRole('button', { name: 'More', exact: true }).click();
    const directory = seller.page.getByRole('button', { name: 'Customer Directory' });
    await directory.waitFor();
    const directoryBox = await directory.boundingBox();
    assert.ok(directoryBox && directoryBox.height >= 44 && directoryBox.width >= 44, `Customer Directory is a phone target, box ${JSON.stringify(directoryBox)}`);
    assert.equal(await seller.page.getByRole('button', { name: 'Reports', exact: true }).count(), 0, 'An RSO phone does not offer Reports');
    await seller.page.setViewportSize({ width: 360, height: 568 });
    const moreFit = await seller.page.evaluate(() => {
        const sheet = document.querySelector('.ax-modal-sheet');
        const body = sheet?.querySelector('.ax-modal-body');
        const buttons = [...(body?.querySelectorAll('.ax-btn') || [])];
        const last = buttons[buttons.length - 1];
        if (!sheet || !body || !last) return { missing: true };
        last.scrollIntoView({ block: 'nearest' });
        const sheetBox = sheet.getBoundingClientRect();
        const box = last.getBoundingClientRect();
        return {
            missing: false,
            label: (last.textContent || '').trim(),
            fullyInside: box.top >= sheetBox.top - 1 && box.bottom <= sheetBox.bottom + 1 && box.height >= 44,
            top: Math.round(box.top),
            bottom: Math.round(box.bottom),
            sheetTop: Math.round(sheetBox.top),
            sheetBottom: Math.round(sheetBox.bottom),
            canScroll: body.scrollHeight > body.clientHeight + 1,
        };
    });
    assert.equal(moreFit.missing, false, 'The More sheet is open');
    assert.equal(moreFit.label, 'Data Fill Rate');
    assert.ok(moreFit.fullyInside, `The last More item can be scrolled fully into the sheet, ${JSON.stringify(moreFit)}`);
    await seller.page.setViewportSize({ width: 360, height: 780 });
    await seller.page.keyboard.press('Escape');
    await directory.waitFor({ state: 'hidden' });
    const longStrip = await seller.page.evaluate(() => {
        const line = document.querySelector('.floor-strip p');
        if (!line) return { missing: true };
        const previous = line.textContent;
        line.textContent = 'You are with a customer. The next walking goes to BalasubramanianKrishnamurthyIyerNadarSubramanianVenkateswaran. 1 present name is ahead. You have received 2 walkings today.';
        const body = document.querySelector('.ax-screen-body');
        const box = line.getBoundingClientRect();
        const result = {
            missing: false,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            lineOverflow: line.scrollWidth - line.clientWidth,
            lineRight: Math.round(box.right),
            view: window.innerWidth,
        };
        line.textContent = previous;
        return result;
    });
    assert.equal(longStrip.missing, false, 'The walking strip is on the phone');
    assert.ok(longStrip.bodyOverflow <= 1 && longStrip.lineOverflow <= 1, `A long walking name stays on the phone, page ${longStrip.bodyOverflow}, line ${longStrip.lineOverflow}`);
    assert.ok(longStrip.lineRight <= longStrip.view + 1, `A long walking name stays inside the phone, right ${longStrip.lineRight} view ${longStrip.view}`);
    const mineTrail = await seller.page.evaluate(() => {
        const body = document.querySelector('.ax-screen-body');
        const pad = getComputedStyle(body).paddingBottom;
        body.scrollTop = body.scrollHeight;
        const mine = document.querySelector('.floor-mine');
        const bar = document.querySelector('.ax-actionbar');
        return {
            pad,
            overflows: body.scrollHeight > body.clientHeight + 1,
            gap: Math.round(bar.getBoundingClientRect().top - mine.getBoundingClientRect().bottom),
        };
    });
    assert.equal(mineTrail.pad, '16px');
    if (mineTrail.overflows) {
        assert.ok(mineTrail.gap >= 0 && mineTrail.gap <= 32, `The phone form ends at Close, gap ${mineTrail.gap}px`);
    }
    await seller.page.setViewportSize({ width: 1440, height: 900 });
    await seller.page.getByRole('status', { name: '3 floor notices' }).waitFor();
    const draftStarted = Date.now() + 3000;
    while (report.drafts.length === draftsBeforeClose && Date.now() < draftStarted) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(report.drafts.length > draftsBeforeClose, 'a form save was on its way');
    await closeForm.click();
    await seller.page.getByText('You have no open customer.').waitFor();
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(await seller.page.getByText('That visit is not open.').count(), 0);
    await seller.page.goto(`${base}/dashboard`);
    await seller.page.getByText('You have received 2 walkings today.').waitFor();
    assert.equal(await seller.page.getByRole('button', { name: 'Give this walking' }).count(), 0);
    await seller.page.setViewportSize({ width: 360, height: 780 });
    const dashStrip = await seller.page.evaluate(() => {
        const line = document.querySelector('.floor-strip p');
        const strip = document.querySelector('.floor-strip');
        if (!line || !strip) return { missing: true };
        const previous = line.textContent;
        line.textContent = 'You are with a customer. The next walking goes to BalasubramanianKrishnamurthyIyerNadarSubramanianVenkateswaran. 1 present name is ahead. You have received 2 walkings today.';
        const lineBox = line.getBoundingClientRect();
        const stripBox = strip.getBoundingClientRect();
        const result = {
            missing: false,
            lineOverflow: line.scrollWidth - line.clientWidth,
            stripRight: Math.round(stripBox.right),
            lineRight: Math.round(lineBox.right),
            view: window.innerWidth,
        };
        line.textContent = previous;
        return result;
    });
    assert.equal(dashStrip.missing, false, 'The walking strip is on the phone home');
    assert.ok(dashStrip.lineOverflow <= 1, `A long walking name stays in the strip on the phone home, line ${dashStrip.lineOverflow}`);
    assert.ok(dashStrip.stripRight <= dashStrip.view + 1 && dashStrip.lineRight <= dashStrip.view + 1, `A long walking name stays inside the phone home, strip ${dashStrip.stripRight} line ${dashStrip.lineRight} view ${dashStrip.view}`);
    await seller.page.goto(`${base}/floor`);
    await seller.page.getByText('No permission').waitFor();
    await seller.context.close();

    report.rsoClosed = false;
    report.rsoCloseStarted = false;
    const filledMine = {
        ...mine,
        openVisit: {
            ...mine.openVisit,
            customerName: 'Asha',
            customerMobile: '9812345678',
            purchased: true,
            kittyEnrolled: true,
            source: 'gate',
        },
    };
    const stuck = await openSession(rso, [showroom(7, 'TEST', 'Trading showroom')], {
        mineBody: filledMine,
        failMeAfterClose: true,
    });
    await stuck.page.setViewportSize({ width: 1440, height: 900 });
    await stuck.page.goto(`${base}/floor/mine`);
    await stuck.page.getByRole('button', { name: 'Close this customer' }).waitFor();
    await stuck.page.getByRole('button', { name: 'Close this customer' }).click();
    await stuck.page.getByText('This customer is closed. The floor could not be refreshed.').waitFor();
    assert.equal(await stuck.page.getByRole('button', { name: 'Close this customer' }).count(), 0);
    await stuck.page.getByRole('button', { name: 'Try again' }).first().click();
    await stuck.page.getByText('You have no open customer.').waitFor();
    assert.equal(await stuck.page.getByText('This customer is closed. The floor could not be refreshed.').count(), 0);
    await stuck.context.close();

    const unassigned = { ...rso, id: 40, full_name: 'Unassigned', branch_ids: [] };
    const lone = await openSession(unassigned, [], { noShowroom: true });
    await lone.page.setViewportSize({ width: 1440, height: 900 });
    await lone.page.goto(`${base}/floor/mine`);
    await lone.page.getByText('No active showroom is assigned.').first().waitFor();
    assert.equal(await lone.page.getByText('You have no open customer.').count(), 0);
    await lone.page.goto(`${base}/dashboard`);
    await lone.page.getByText('No active showroom is assigned.').first().waitFor();
    assert.equal(await lone.page.getByText('You have no open customer.').count(), 0);
    await lone.context.close();

    const floorManager = { id: 4, role: 'floor_manager', account_type: 'employee', full_name: 'Lata', emp_code: 'F1', branch_ids: [7] };
    const gatePhone = await openSession(floorManager, [showroom(7, 'TEST', 'Trading showroom')]);
    await gatePhone.page.setViewportSize({ width: 360, height: 780 });
    await gatePhone.page.goto(`${base}/floor`);
    await gatePhone.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More', exact: true }).click();
    assert.equal(await gatePhone.page.getByRole('button', { name: 'Reports', exact: true }).count(), 0, 'A floor manager phone does not offer Reports');
    assert.equal(await gatePhone.page.getByRole('button', { name: 'Payments', exact: true }).count(), 0, 'A floor manager phone does not offer Payments');
    const vendors = gatePhone.page.getByRole('button', { name: 'Vendors', exact: true });
    await vendors.waitFor();
    const vendorsBox = await vendors.boundingBox();
    assert.ok(vendorsBox && vendorsBox.height >= 44, `Vendors is a phone target, box ${JSON.stringify(vendorsBox)}`);
    await gatePhone.page.keyboard.press('Escape');
    await vendors.waitFor({ state: 'hidden' });
    await gatePhone.context.close();

    assert.deepEqual(report.pageErrors, []);
} finally {
    await browser.close();
}
