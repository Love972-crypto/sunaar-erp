/* Run with the fixture-mode Vite server through run-fixtures.mjs.
 * Capacitor's Android bridge and the clock are simulated; all APIs are local fixtures. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
await assertFixtureServer(base);
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const context = await browser.newContext({
        viewport: { width: 360, height: 800 }, hasTouch: true, timezoneId: 'America/Los_Angeles',
    });
    await context.addInitScript(() => {
        window.androidBridge = {};
        window.Capacitor = {
            PluginHeaders: [{ name: 'OccasionReminders', methods:
                ['takeOpen', 'selectAccount'].map(name => ({ name, rtype: 'promise' })) },
                { name: 'OccasionCall', methods: [{ name: 'dial', rtype: 'promise' }] }],
            async nativePromise(plugin, method, options) {
                if (plugin === 'OccasionCall' && method === 'dial') {
                    window.fixtureDial = options.number;
                    return {};
                }
                if (method === 'takeOpen') {
                    const open = sessionStorage.getItem('fixture.tapOwner') === options.owner;
                    if (open) sessionStorage.removeItem('fixture.tapOwner');
                    return { open };
                }
                return { enabled: false, allowed: false };
            },
        };
    });
    let user = {
        id: 91, account_type: 'employee', role: 'user', role_display: 'User', is_active: true,
        full_name: 'Fixture RSO', email: 'daily.rso@example.test', emp_code: '0091',
        branch_id: 7, branch_ids: [7], branch_code: 'FIX', branch_name: 'Fixture showroom',
    };
    const workPath = '/crm/follow-ups';
    let credentialResult = 'success';
    let meResult = 'success';
    let offlineSignOut = false;
    let meHold;
    let signedAt;
    let queueDayOverride;
    let includePurchasePriority = true;
    let logins = 0;
    let sessionChecks = 0;
    let queueReads = 0;
    let reminderReads = 0;
    const occasionDay = '2026-12-06';
    const occasionRows = [
        { source: 'occasion', source_id: '7/HP', unique_customer_id: '7/HP', customer_code: 'HP',
            customer_name: 'Tomorrow high buyer', priority_level: 'high', detail: 'Birthday and Winter Preview' },
        { source: 'occasion', source_id: '7/SP', unique_customer_id: '7/SP', customer_code: 'SP',
            customer_name: 'Occasion day buyer', priority_level: 'standard', detail: 'Anniversary' },
    ].map(row => ({ ...row, branch_id: 7, branch_code: 'FIX', due_date: occasionDay, owner_name: user.full_name }));
    const savedWishes = new Map();
    const submitKeys = [];
    let loseFirstWishResponse = true;
    let wishDetailState = 'allowed';
    let lateOptOut = false;
    const unexpectedWrites = [];
    const jwtPart = (part) => Buffer.from(JSON.stringify(part)).toString('base64url');
    const tokenFor = (iat) => [
        jwtPart({ alg: 'HS256', typ: 'JWT' }),
        jwtPart({ sub: String(user.id), account_type: user.account_type, role: user.role,
            iat, exp: signedAt + 86400, sv: 0, emp_code: user.emp_code, branch_ids: user.branch_ids }),
        'fixture-signature',
    ].join('.');
    await context.route('**/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (url.pathname === '/api/auth/logout' && offlineSignOut) return route.abort('internetdisconnected');
        if (url.pathname === '/api/auth/login' && req.method() === 'POST') {
            if (credentialResult === 'offline') return route.abort('internetdisconnected');
            if (credentialResult === 'denied') {
                return route.fulfill({ status: 401, json: { message: 'Invalid email or password.' } });
            }
            logins++;
            const token = tokenFor(credentialResult === 'missing-iat' ? undefined : signedAt);
            return route.fulfill({ json: { message: 'Login successful.', token, user } });
        }
        if (url.pathname === '/api/auth/me' && req.method() === 'GET') {
            sessionChecks++;
            await meHold;
            if (meResult === 'offline') return route.abort('internetdisconnected');
            return route.fulfill({ json: { user } });
        }
        if (url.pathname === '/api/crm/occasion-reminders' && req.method() === 'GET') {
            reminderReads++;
            const businessDate = new Date(signedAt * 1000 + 19800000).toISOString().slice(0, 10);
            const tomorrow = new Date(Date.parse(businessDate) + 86400000).toISOString().slice(0, 10);
            const rows = tomorrow === occasionDay ? [occasionRows[0]] : [];
            return route.fulfill({ json: { business_date: businessDate, occasion_date: tomorrow,
                rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 50 } });
        }
        if (url.pathname === '/api/crm/work-queue' && req.method() === 'GET') {
            assert.equal(url.searchParams.get('view'), 'today');
            queueReads++;
            const businessDate = queueDayOverride ?? new Date(signedAt * 1000 + 19800000).toISOString().slice(0, 10);
            const baseRow = { source: 'task', source_id: 1, customer_name: 'Fixture queue customer', customer_code: 'FIX-1',
                branch_code: 'FIX', due_date: businessDate, state: 'open' };
            if (user.id === 92) baseRow.customer_name = 'Second employee customer';
            const rows = includePurchasePriority ? [
                { ...baseRow, priority_level: 'high', total_spend: '324300.00', repeat_purchases: 3, last_purchase: '2026-12-01' },
                { ...baseRow, source_id: 2, customer_code: 'FIX-2', customer_name: 'First-time buyer', priority_level: 'standard',
                    total_spend: 42000, repeat_purchases: 0, last_purchase: '2026-11-17' },
                { ...baseRow, source_id: 3, customer_code: 'FIX-3', customer_name: 'Missing history', priority_level: 'unranked',
                    total_spend: null, repeat_purchases: null, last_purchase: null, priority_review: true },
                { ...baseRow, source_id: 4, customer_code: 'FIX-4', customer_name: 'Verified inactive buyer', priority_level: 'unranked',
                    total_spend: 0, repeat_purchases: 0, purchase_count: 0, last_purchase: null, priority_review: false },
            ] : [baseRow];
            if (businessDate === occasionDay) {
                if (!savedWishes.has('HP') && wishDetailState !== 'opted-out') rows.unshift(occasionRows[0]);
                if (!savedWishes.has('SP')) rows.push(occasionRows[1]);
                if (savedWishes.has('HP') && !lateOptOut) rows.push({ ...occasionRows[1],
                    source_id: '7/LATE', unique_customer_id: '7/LATE', customer_code: 'LATE', customer_name: 'Late opt-out buyer' });
            }
            return route.fulfill({ json: { view: 'today', business_date: businessDate,
                rows, total: rows.length, pages: 1, page: 1, perPage: 15, counts: { today: rows.length, overdue: 0 },
                summary: { tasks: rows.length, scheme_callbacks: 0, occasions: 0 } } });
        }
        if (url.pathname === '/api/crm/occasion-wish') {
            if (req.method() === 'GET') {
                if (wishDetailState === 'offline') return route.abort('internetdisconnected');
                const { branchId, custId, celebrationDate } = Object.fromEntries(url.searchParams);
                if ((custId === 'HP' && wishDetailState === 'opted-out') || (custId === 'LATE' && lateOptOut)) {
                    return route.fulfill({ status: 404, json: { message: 'Occasion unavailable.' } });
                }
                assert.equal(branchId, '7');
                assert.equal(celebrationDate, occasionDay);
                return route.fulfill({ json: savedWishes.get(custId) || { id: null, call_status: 'pending', mobile: '+1 (202) 555-0148' } });
            }
            const multipart = req.headers()['content-type'].includes('multipart/form-data');
            const body = multipart ? await new Response(req.postDataBuffer(), { headers: { 'Content-Type': req.headers()['content-type'] } }).formData() : null;
            const fields = multipart ? Object.fromEntries(body) : req.postDataJSON();
            assert.equal(String(fields.branchId), '7');
            assert.equal(fields.celebrationDate, occasionDay);
            assert.match(fields.requestKey, /^[a-zA-Z0-9_-]{16,100}$/);
            if (fields.custId === 'LATE') {
                lateOptOut = true;
                return route.fulfill({ status: 404, json: { message: 'Occasion unavailable.' } });
            }
            submitKeys.push(fields.requestKey);
            if (multipart) {
                assert.equal(fields.attachment.name, 'wish.png');
                assert.equal(fields.privateLink, 'https://share.example.test/private');
            } else {
                assert.equal(fields.attachment, undefined);
                assert.equal(fields.privateLink, undefined);
            }
            const receipt = { id: multipart ? 7 : 8, call_status: 'wished', evidence: {
                fileName: fields.attachment?.name || null, contentType: fields.attachment?.type || null, privateLink: fields.privateLink || null,
            } };
            savedWishes.set(fields.custId, receipt);
            if (loseFirstWishResponse) { loseFirstWishResponse = false; return route.abort(); }
            return route.fulfill({ json: receipt });
        }
        if (url.pathname === '/api/crm/occasion-wish/7/attachment') {
            assert.match(req.headers().authorization, /^Bearer /);
            const mime = savedWishes.get('HP')?.evidence.contentType;
            if (mime === 'audio/wav') {
                const wave = Buffer.alloc(44 + 800);
                wave.write('RIFF', 0); wave.writeUInt32LE(wave.length - 8, 4);
                wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20);
                wave.writeUInt16LE(1, 22); wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(8000, 28);
                wave.writeUInt16LE(1, 32); wave.writeUInt16LE(8, 34);
                wave.write('data', 36); wave.writeUInt32LE(800, 40); wave.fill(128, 44);
                return route.fulfill({ contentType: mime, body: wave });
            }
            if (mime === 'video/mp4') return route.fulfill({ contentType: mime, body: Buffer.alloc(0) });
            return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmjMAAAAASUVORK5CYII=', 'base64') });
        }
        if (url.pathname === '/api/crm/celebrations' && req.method() === 'GET') {
            const rows = occasionRows.filter(row => user.id === 91 && savedWishes.has(row.customer_code)).map(row => ({
                branch_id: row.branch_id, customer_id: row.customer_code, customer_name: row.customer_name,
                celebration_date: occasionDay, call_status: 'wished', occasions: [{ type: 'birthday' }], call_history: [],
            }));
            return route.fulfill({ json: { rows, page: 1, total: rows.length } });
        }
        const live = answerLiveEvents(route);
        if (live) return live;
        if (req.method() !== 'GET') unexpectedWrites.push(`${req.method()} ${url.pathname}`);
        return route.fulfill({ status: 503, json: { message: 'Unavailable in fixture.' } });
    });

    let page = await context.newPage();
    const submitCredentials = async (twice = false) => {
        signedAt = Math.floor(await page.evaluate(() => Date.now()) / 1000);
        await page.locator('#email').fill(user.email);
        await page.locator('#password').fill('FixturePassword123');
        await page.locator('form').evaluate((form, twice) => {
            form.requestSubmit();
            if (twice) form.requestSubmit();
        }, twice);
    };
    const enterCredentials = async () => {
        const beforeQueue = queueReads;
        await Promise.all([
            page.waitForResponse(resp => new URL(resp.url()).pathname === '/api/crm/work-queue' && resp.ok()),
            submitCredentials(true),
        ]);
        await page.waitForURL(url => url.pathname === workPath);
        await page.locator('#follow-ups-work-tab-today[aria-selected="true"]').waitFor();
        await page.getByText('Fixture queue customer', { exact: true }).first().waitFor();
        assert.ok(queueReads > beforeQueue, 'verified employee reads today’s ERP call queue');
    };
    const checkDailyGate = async () => {
        await page.waitForURL('**/login?reason=daily');
        await page.locator('#daily-sign-in').waitFor();
        assert.equal(await page.locator('#main-content').count(), 0);
        assert.deepEqual(await page.evaluate(() =>
            ['sunaar.token', 'sunaar.user', 'sunaar.loginDayIST'].map(key => localStorage.getItem(key))
        ), [null, null, null]);
    };

    await context.clock.install({ time: new Date('2026-12-05T18:29:00Z') });
    await page.goto(`${base}${workPath}`);
    await page.evaluate(id => sessionStorage.setItem('fixture.tapOwner', String(id)), user.id);
    for (const scenario of ['denied', 'offline']) {
        credentialResult = scenario;
        await submitCredentials();
        await page.locator('form [role=alert]').waitFor();
        assert.equal(await page.locator('#main-content').count(), 0);
        assert.equal(queueReads, 0, 'failed or offline sign-in must not fetch employee calls');
        assert.equal(reminderReads, 0, 'tomorrow’s reminders also wait for employee sign-in');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('fixture.tapOwner')), String(user.id));
        assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.loginDayIST')), null);
    }
    credentialResult = 'success';
    await page.goto(`${base}/login`);
    await enterCredentials();
    assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.loginDayIST')), '2026-12-05');
    const cards = page.locator('#follow-ups-work-queue-panel .ax-list-card');
    assert.equal(await cards.filter({ hasText: 'Tomorrow high buyer' }).count(), 0);
    const reminders = page.getByRole('region', { name: 'Tomorrow’s occasions' });
    await reminders.getByText(/06-Dec-2026 · 1 high-priority customer/).waitFor();
    await reminders.getByRole('button', { name: 'Tomorrow’s occasions', expanded: true }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('fixture.tapOwner')), null);
    const preview = reminders.locator('.ax-list-card');
    await preview.locator('.ax-list-head').click();
    assert.equal(await preview.count(), 1);
    for (const value of ['Tomorrow high buyer', 'Birthday and Winter Preview', user.full_name, '06-Dec-2026']) {
        assert.ok(await preview.getByText(value, { exact: true }).isVisible());
    }
    assert.equal(await preview.getByRole('button', { name: /wish|call|celebrat/i }).count(), 0);
    assert.equal(await reminders.getByText('Occasion day buyer').count(), 0);
    const previousTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    for (const width of [360, 905, 1240]) {
        await page.setViewportSize({ width, height: 800 });
        for (const theme of ['light', 'dark', 'ai']) {
            await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
            const fits = await reminders.evaluate(section => section.scrollWidth <= section.clientWidth + 1);
            assert.ok(fits, `reminder section fits ${width}px in ${theme} theme`);
        }
    }
    await page.evaluate(t => {
        if (t == null) delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = t;
    }, previousTheme);
    await page.setViewportSize({ width: 360, height: 800 });
    await reminders.getByRole('button', { name: 'Tomorrow’s occasions' }).click();
    // A new Android intent can arrive while this same queue is already mounted.
    await page.evaluate(id => {
        sessionStorage.setItem('fixture.tapOwner', String(id));
        window.dispatchEvent(new Event('sunaar:open-occasion-reminders'));
    }, user.id);
    await reminders.getByRole('button', { name: 'Tomorrow’s occasions', expanded: true }).waitFor();
    await reminders.getByRole('button', { name: 'Tomorrow’s occasions' }).click();
    await page.getByRole('tab', { name: 'Follow-up tasks' }).click();
    await page.evaluate(id => {
        sessionStorage.setItem('fixture.tapOwner', String(id));
        document.dispatchEvent(new Event('resume'));
    }, user.id);
    await reminders.getByRole('button', { name: 'Tomorrow’s occasions', expanded: true }).waitFor();
    assert.equal(await page.locator('#follow-ups-work-tab-today').getAttribute('aria-selected'), 'true');
    await page.goto(`${base}/crm/celebrations`);
    await page.getByRole('heading', { name: 'Celebrations', exact: true }).first().waitFor();
    await page.evaluate(id => {
        sessionStorage.setItem('fixture.tapOwner', String(id));
        window.dispatchEvent(new Event('sunaar:open-occasion-reminders'));
    }, user.id);
    await page.waitForURL(url => url.pathname === workPath);
    await reminders.getByRole('button', { name: 'Tomorrow’s occasions', expanded: true }).waitFor();
    await page.getByText('Fixture queue customer', { exact: true }).first().waitFor();
    assert.deepEqual(await cards.locator('.ax-list-head .ax-badge').allTextContents(), ['High priority', 'Standard priority', 'Unranked', 'Unranked']);
    const high = cards.nth(0);
    await high.locator('.ax-list-head').click();
    for (const value of ['₹3,24,300', '3', '01-Dec-2026']) assert.ok(await high.locator('.ax-list-fact-v').getByText(value, { exact: true }).isVisible());
    const standard = cards.nth(1);
    await standard.locator('.ax-list-head').click();
    assert.ok(await standard.locator('.ax-list-fact-v').getByText('0', { exact: true }).isVisible());
    const unranked = cards.nth(2);
    await unranked.locator('.ax-list-head').click();
    assert.ok(await unranked.getByText('Needs review before ranking').isVisible());
    assert.equal(await unranked.locator('.ax-list-fact-v').getByText('Unavailable', { exact: true }).count(), 3);
    const noRecentPurchase = cards.nth(3);
    await noRecentPurchase.locator('.ax-list-head').click();
    assert.ok(await noRecentPurchase.getByText('No qualifying purchase in the last 12 months').isVisible());
    assert.ok(await noRecentPurchase.locator('.ax-list-fact-v').getByText('0', { exact: true }).isVisible());
    includePurchasePriority = false;
    const beforeReload = sessionChecks;
    const beforeRestoreQueue = queueReads;
    let releaseMe;
    meHold = new Promise(resolve => { releaseMe = resolve; });
    const pendingMe = page.waitForRequest(req => new URL(req.url()).pathname === '/api/auth/me');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await pendingMe;
    assert.equal(queueReads, beforeRestoreQueue, 'cached identity alone cannot fetch calls');
    assert.equal(await page.locator('#follow-ups-work-tab-today').count(), 0);
    releaseMe();
    meHold = undefined;
    await page.locator('#follow-ups-work-tab-today[aria-selected="true"]').waitFor();
    await page.getByText('Fixture queue customer', { exact: true }).first().waitFor();
    assert.equal(await cards.locator('.ax-list-head .ax-badge').count(), 0, 'an older ERP response supplies no purchase ranking');
    assert.ok(sessionChecks > beforeReload, 'a same-day reopen validates the existing session');
    assert.equal(logins, 1);

    // Stay on the call list across 00:00 IST without a focus or resume event.
    const remaining = Date.parse('2026-12-05T18:30:00.050Z') - await page.evaluate(() => Date.now());
    assert.ok(remaining > 0, 'the call list opened before the boundary');
    await context.clock.fastForward(remaining);
    await checkDailyGate();
    await enterCredentials();
    assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.loginDayIST')), '2026-12-06');
    assert.deepEqual(await cards.filter({ hasText: /Tomorrow high buyer|Occasion day buyer/ })
        .locator('.ax-list-title .customer360-cell span').allTextContents(), ['Tomorrow high buyer', 'Occasion day buyer']);
    await reminders.getByText(/07-Dec-2026 · 0 high-priority customers/).waitFor();

    const openWish = async name => {
        const row = cards.filter({ hasText: name });
        await row.locator('.ax-list-head').click();
        await row.getByRole('button', { name: 'Call & wish' }).click();
        const drawer = page.getByRole('dialog', { name });
        await drawer.getByRole('button', { name: 'Call customer' }).waitFor();
        return drawer;
    };
    const wish = await openWish('Tomorrow high buyer');
    assert.equal(await page.evaluate(() => window.fixtureDial), undefined);
    wishDetailState = 'offline';
    const queueReadsBeforeOffline = queueReads;
    await wish.getByRole('button', { name: 'Call customer' }).click();
    await wish.getByRole('alert').first().waitFor();
    assert.equal(await page.evaluate(() => window.fixtureDial), undefined, 'an offline drawer cannot dial a stored number');
    assert.equal(queueReads, queueReadsBeforeOffline, 'network loss alone does not refresh the queue');
    wishDetailState = 'opted-out';
    await wish.getByRole('button', { name: 'Call customer' }).click();
    await wish.getByText('Wish details unavailable').waitFor();
    assert.equal(await page.evaluate(() => window.fixtureDial), undefined, 'an intervening opt-out prevents the dial');
    assert.equal(await wish.getByRole('button', { name: 'Mark Wished' }).count(), 0);
    await cards.filter({ hasText: 'Tomorrow high buyer' }).waitFor({ state: 'detached' });
    wishDetailState = 'allowed';
    await wish.getByRole('button', { name: 'Retry', exact: true }).click();
    await wish.getByRole('button', { name: 'Call customer' }).click();
    await page.waitForFunction(() => window.fixtureDial === '+12025550148');
    assert.equal(await page.evaluate(() => window.fixtureDial), '+12025550148');
    assert.equal(submitKeys.length, 0, 'opening the dialer never records a wish');
    for (const width of [360, 905, 1240]) {
        await page.setViewportSize({ width, height: 800 });
        for (const theme of ['light', 'dark', 'ai']) {
            await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
            assert.ok(await wish.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `wish drawer fits ${width}px in ${theme} theme`);
        }
    }
    await page.setViewportSize({ width: 360, height: 800 });
    await wish.getByLabel('Private link (optional)').fill('http://share.example.test/private');
    await wish.getByRole('button', { name: 'Mark Wished' }).click();
    await wish.getByText('Enter an HTTPS link without a username or password.').waitFor();
    assert.equal(submitKeys.length, 0);
    await wish.getByLabel('Private link (optional)').fill('https://share.example.test/private');
    await wish.locator('input[type=file]').setInputFiles({ name: 'wish.png', mimeType: 'image/png', buffer: Buffer.from('test evidence') });
    await wish.getByRole('button', { name: 'Mark Wished' }).evaluate(button => { button.click(); button.click(); });
    await wish.getByRole('alert').first().waitFor();
    assert.equal(submitKeys.length, 1, 'two taps made one request even when the response was lost');
    await wish.getByRole('button', { name: 'Mark Wished' }).click();
    await wish.getByText('Saved in ERP', { exact: false }).waitFor();
    assert.deepEqual(submitKeys.slice(0, 2), [submitKeys[0], submitKeys[0]], 'lost response keeps the same request key');
    assert.equal(await wish.getByRole('link', { name: 'Open private link' }).getAttribute('href'), 'https://share.example.test/private');
    await wish.getByRole('button', { name: 'View attachment' }).click();
    await wish.getByRole('img', { name: 'wish.png' }).waitFor();
    await wish.getByRole('button', { name: 'Done' }).click();
    assert.equal(await cards.filter({ hasText: 'Tomorrow high buyer' }).count(), 0);
    const denied = await openWish('Late opt-out buyer');
    await denied.getByRole('button', { name: 'Mark Wished' }).click();
    await denied.getByText('Wish details unavailable').waitFor();
    await page.keyboard.press('Escape');
    await denied.waitFor({ state: 'detached' });
    await cards.filter({ hasText: 'Late opt-out buyer' }).waitFor({ state: 'detached' });
    assert.equal(savedWishes.has('LATE'), false);
    const optional = await openWish('Occasion day buyer');
    await optional.getByRole('button', { name: 'Mark Wished' }).click();
    await optional.getByText('No attachment or link added.').waitFor();
    await optional.getByRole('button', { name: 'Done' }).click();
    await page.goto(`${base}/crm/celebrations?branchId=7&customerId=HP&from=${occasionDay}`);
    await page.getByRole('button', { name: 'View saved wish' }).click();
    const saved = page.getByRole('dialog', { name: 'Tomorrow high buyer' });
    await saved.getByText('Saved in ERP', { exact: false }).waitFor();
    assert.equal(await saved.getByRole('button', { name: 'Mark Wished' }).count(), 0);
    assert.equal(await saved.getByRole('link', { name: 'Open private link' }).getAttribute('href'), 'https://share.example.test/private');
    await saved.getByRole('button', { name: 'View attachment' }).click();
    await saved.getByRole('img', { name: 'wish.png' }).waitFor();
    await saved.getByRole('button', { name: 'Done' }).click();
    // A WebView may lay out an audio element with height:auto at zero even with controls.
    // Check the controls' actual box; metadata or programmatic playback alone cannot detect this.
    for (const [kind, mime, minimumHeight] of [['audio', 'audio/wav', 40], ['video', 'video/mp4', 80]]) {
        const previous = savedWishes.get('HP');
        savedWishes.set('HP', { ...previous, evidence: { fileName: `Recorded wish.${mime.split('/')[1]}`, contentType: mime } });
        await page.getByRole('button', { name: 'View saved wish' }).click();
        await saved.getByRole('button', { name: 'View attachment' }).click();
        const player = saved.locator(kind);
        await player.waitFor();
        const size = await player.evaluate(el => {
            const rect = el.getBoundingClientRect();
            return { width: rect.width, height: rect.height, available: el.parentElement.clientWidth, controls: el.controls };
        });
        assert.ok(size.controls && size.width >= 160 && size.width <= size.available + 1 && size.height >= minimumHeight,
            `${kind} controls must be visible and fit the drawer: ${JSON.stringify(size)}`);
        await saved.getByRole('button', { name: 'Done' }).click();
    }
    await page.goto(`${base}${workPath}`);
    await page.getByText('Fixture queue customer', { exact: true }).first().waitFor();

    // Android may suspend all timers. Jump the system clock without firing
    // them, then notify the WebView as it returns from the background.
    await context.clock.setSystemTime(new Date('2026-12-06T18:30:01Z'));
    await page.evaluate(() => document.dispatchEvent(new Event('resume')));
    await checkDailyGate();
    await enterCredentials();

    // Close the WebView before midnight and start the next workday in a new
    // WebView with the same persistent storage. No prior-day /me is allowed.
    await page.close();
    page = await context.newPage();
    await context.clock.setSystemTime(new Date('2026-12-07T18:30:01Z'));
    const beforeColdStart = sessionChecks;
    await page.goto(`${base}${workPath}`);
    await checkDailyGate();
    assert.equal(sessionChecks, beforeColdStart);
    assert.equal(logins, 3, 'each tested workday requires the credential form');
    await enterCredentials();
    const beforeOffline = queueReads;
    meResult = 'offline';
    const failedMe = page.waitForEvent('requestfailed', req => new URL(req.url()).pathname === '/api/auth/me');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await failedMe;
    await page.waitForURL(url => url.pathname === '/login');
    assert.equal(await page.locator('#follow-ups-work-tab-today').count(), 0);
    assert.equal(queueReads, beforeOffline, 'offline ERP verification cannot unlock calls');
    assert.equal(logins, 4, 'each successful double-submit made only one login');
    meResult = 'success';

    // A real-looking current-day cache stamp cannot override a token for another workday,
    // nor a response that is missing its issuance timestamp, even with a successful /me.
    const today = new Date(signedAt * 1000 + 19800000).toISOString().slice(0, 10);
    for (const iat of [signedAt - 86400, signedAt + 86400, 'invalid', undefined]) {
        await page.evaluate(({ user, token, today }) => {
            localStorage.setItem('sunaar.user', JSON.stringify(user));
            localStorage.setItem('sunaar.token', token);
            localStorage.setItem('sunaar.loginDayIST', today);
        }, { user, token: tokenFor(iat), today });
        await page.goto(`${base}${workPath}`);
        await checkDailyGate();
        assert.equal(queueReads, beforeOffline);
    }
    credentialResult = 'missing-iat';
    await submitCredentials();
    await page.locator('form [role=alert]').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.token')), null);
    assert.equal(queueReads, beforeOffline);

    credentialResult = 'success';
    queueDayOverride = '2026-12-07';
    await Promise.all([
        page.waitForResponse(resp => new URL(resp.url()).pathname === '/api/crm/work-queue' && resp.ok()),
        submitCredentials(),
    ]);
    await checkDailyGate();
    assert.ok(queueReads > beforeOffline);
    assert.equal(await page.getByText('Fixture queue customer', { exact: true }).count(), 0);
    assert.deepEqual(unexpectedWrites, [], 'daily expiry never sends a server logout');

    // Same phone, actual sign-out form and second login, including an offline
    // sign-out after opening a private attachment. Revisit the identical register
    // URL: no old query result, drawer, file name, blob URL or private link remains.
    queueDayOverride = undefined;
    await enterCredentials();
    const registerPath = '/crm/celebrations?from=' + occasionDay + '&to=' + occasionDay;
    await page.goto(base + registerPath);
    const privateCard = page.locator('.ax-list-card').filter({ hasText: 'Tomorrow high buyer' });
    await privateCard.locator('.ax-list-head').click();
    await privateCard.getByRole('button', { name: 'View saved wish' }).click();
    const proof = page.getByRole('dialog', { name: 'Tomorrow high buyer' });
    await proof.getByRole('button', { name: 'View attachment' }).click();
    await proof.locator('[src^="blob:"]').waitFor();
    await proof.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    offlineSignOut = true;
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByRole('button', { name: 'Yes, sign out', exact: true }).click();
    await page.waitForURL(url => url.pathname === '/login');
    assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.token')), null);
    user = { ...user, id: 92, emp_code: '0092', full_name: 'Second RSO', email: 'second@example.test' };
    includePurchasePriority = false;
    await submitCredentials();
    await page.getByText('Second employee customer', { exact: true }).first().waitFor();
    assert.equal(await page.getByText('Fixture queue customer', { exact: true }).count(), 0);
    await page.goto(base + registerPath);
    await page.getByText(/no celebrations/i).first().waitFor();
    assert.equal(await page.getByText('Tomorrow high buyer', { exact: true }).count(), 0);
    assert.equal(await page.locator('[src^="blob:"], [href="https://share.example.test/private"]').count(), 0);
    console.log('Passed denied/offline login, verified employee calls, sorted purchase badges and evidence, missing history, older ERP response, double submit, same-day verified reopen, offline restore, midnight, resume, stale/future/malformed tokens and mismatched ERP day; no extra punch writes.');
} finally {
    await browser.close();
}
