/* Synthetic AI UI regression. Every API request is intercepted. No real
   authentication, Gemini request, customer data or database mutation occurs.
   Run against local Vite with an existing Playwright installation. */
/* Playwright is deliberately not a project dependency: this suite runs against
   an existing install. Set PLAYWRIGHT_MODULE to its path when it is not
   resolvable from this repository. */
let chromium;
try {
    ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright'));
} catch (error) {
    console.error([
        'Playwright could not be loaded, so the AI browser suite did not run.',
        'It is not a dependency of this repository. Point at an existing install:',
        '  PLAYWRIGHT_MODULE=<path to a playwright module> node web/test/aiAssistant.browser.cjs',
        'A local Vite dev server must also be running (npm --prefix web run dev),',
        'or set AI_BROWSER_URL to another origin.',
        `Underlying error: ${error.message}`,
    ].join(String.fromCharCode(10)));
    process.exit(2);
}
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const base = process.env.AI_BROWSER_URL || 'http://127.0.0.1:5173';
const output = process.env.AI_BROWSER_OUTPUT || path.join(os.tmpdir(), 'sunaar-ai-assistant-check');
const STAFF = { id: 999992, role: 'super_admin', account_type: 'admin', full_name: 'AI Browser Preview', role_display: 'Super Admin', branch_ids: [25] };
const PAGES = [
    { pageKey: 'targets.achievement', title: 'Achievement', path: '/sales/achievement', mode: 'live', questions: ['Explain my target progress.', 'How much daily sales effort is needed?', 'Explain the calculation.'] },
    { pageKey: 'sales.dashboard', title: 'Sales', path: '/sales/dashboard', mode: 'guidance', questions: ['Explain this page.', 'What should I check next?'] },
    { pageKey: 'crm.customer', title: 'Customer Profile', path: '/crm/customer/*', mode: 'guidance', questions: ['Explain this page.'] },
];
const roleEnvelope = () => ({ data: [], rows: [], items: [], stores: [], rsos: [], total: 0, count: 0, counts: {}, pagination: { page: 1, perPage: 15, total: 0, pages: 0 } });
const scopeKey = (pageKey, filters) => JSON.stringify([pageKey, Object.keys(filters).sort().map((key) => [key, filters[key]])]);
const future = () => new Date(Date.now() + 7 * 86400000).toISOString();
const delay = (duration) => new Promise((resolve) => setTimeout(resolve, duration));
const head = (actual = 640000, target = 1000000) => ({ actual, target, achievement_pct: 64, state: 'behind', is_ratio: false });
const targetData = {
    scheme: { status: 'draft' },
    stores: [{ branch_id: 25, branch_code: 'PREVIEW', branch_name: 'Preview Showroom', heads: { sale: head(), diamond: head(120000, 200000), antique: head(70000, 120000), kitty: head(20000, 40000) } }],
    rsos: [{ rso_key: 'E:101', emp_code: '101', rso_name: 'Preview RSO', branch_code: 'PREVIEW', heads: { sale: head(), diamond: head(120000, 200000), antique: head(70000, 120000), kitty: head(20000, 40000) } }],
};
const customerProfile = {
    identity: { customer_id: 'preview', customer_name: 'Preview Customer With A Long Name', branch_code: 'PREVIEW', branch_name: 'Preview Showroom', mobile: '9000000001' },
    lifetime: { total_bills: 2, lifetime_gross: 240000, lifetime_return: 15000, lifetime_net: 225000 }, bills: [], category_mix: [],
    call_opportunities: { mode: 'suggestions', as_of: '2026-09-11', items: Array.from({ length: 4 }, (_, index) => ({ key: `preview-${index}`, reason: 'draw_reminder', label: `Kitty draw reminder ${index + 1}`, state: 'due', source_label: `Synthetic account ${index + 1}`, context: { summary: 'A scheduled draw can be reviewed in its source account.' }, event_date: '2026-09-14' })), omissions: [], source_warnings: [] },
};

function assistantMessage(id, summary = 'Your saved target plan is ready.') {
    return {
        id: `${id}-assistant`, role: 'assistant', content: summary, createdAt: new Date().toISOString(),
        answer: { summary, steps: ['Review the remaining sales target.', 'Focus on the next permitted action in this report.'], encouragement: 'Steady progress comes from a clear daily plan.', evidenceIds: ['preview-sale'], calculationIds: ['preview-effort'] },
        evidence: [{ id: 'preview-sale', label: 'Preview Showroom — Sale', source: 'targets.getDashboard', month: '2026-09', metric: { target: 1000000, actual: 640000, achievementPct: 64, sourceSyncedAt: new Date().toISOString(), coverage: true, status: 'covered', targetStatus: 'configured' } }, { id: 'not-referenced', label: 'Unreferenced evidence must stay hidden', metric: { target: 999 } }],
        calculations: [{ id: 'preview-effort', evidenceId: 'preview-sale', entity: { label: 'Preview Showroom' }, head: 'sale', status: 'ready', target: 1000000, actual: 640000, remaining: 360000, remainingDays: 20, dailySales: 18000, assumptions: ['Calendar days including today; showroom working days are not available.', 'This daily effort is a scenario, not a sales guarantee.'] }],
        limitations: ['No customer list was retrieved on this page.'],
    };
}

async function fixture(browser, { configured = true, seedHistory = true, user = STAFF, uuidFallback = false, initialPath = '/sales/achievement', touch = false, manageModel = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, reducedMotion: 'reduce', hasTouch: touch, isMobile: touch });
    await context.addInitScript((actor) => {
        localStorage.setItem('sunaar.token', 'synthetic-ai-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(actor));
    }, user);
    if (uuidFallback) await context.addInitScript(() => Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true }));
    const state = { currentUser: user, configured, seedHistory, seeded: false, mode: 'normal', stores: new Map(), sendCalls: [], requests: [], errors: [], nextId: 100, delayed: null, expiry: null, manageModel, model: 'gemini-2.5-flash', modelCalls: 0 };
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on('pageerror', (error) => state.errors.push(error.message));
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) {
            if (url.origin === new URL(base).origin) return route.continue();
            return route.fulfill({ status: 404, body: 'Blocked by synthetic fixture' });
        }
        state.requests.push({ path: url.pathname, method: request.method(), params: Object.fromEntries(url.searchParams) });
        const json = (value, status = 200) => route.fulfill({ status, json: value });
        if (url.pathname === '/api/auth/me') return json({ user: state.currentUser });
        if (url.pathname === '/api/events/stream') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': synthetic stream\n\n' });
        if (url.pathname === '/api/ai/status') return json({ enabled: true, configured: state.configured, available: state.configured, retentionDays: 7, pages: state.currentUser.role === 'vendor' ? [] : PAGES,
            ...(state.manageModel ? { model: state.model, modelSource: 'database', canManageModel: true } : {}) });
        if (url.pathname === '/api/ai/models') {
            state.modelCalls += 1;
            if (!state.manageModel) return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: 'AI_FORBIDDEN', message: 'Only a Super Admin can change the assistant model.' }) });
            return json({ models: ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], selected: state.model, source: 'database' });
        }
        if (url.pathname === '/api/ai/model') {
            assert.equal(request.method(), 'PUT');
            state.model = request.postDataJSON().model;
            return json({ model: state.model, source: 'database', enabled: true, configured: true, available: true });
        }
        if (url.pathname === '/api/targets/dashboard') return json(targetData);
        if (url.pathname.startsWith('/api/crm/customer-overview/')) return json(customerProfile);
        if (url.pathname === '/api/ai/chat') {
            assert.equal(request.method(), 'POST');
            const payload = request.postDataJSON();
            state.sendCalls.push(payload);
            assert.deepEqual(Object.keys(payload).sort(), ['contextRevision', ...(payload.conversationId ? ['conversationId'] : []), 'filters', 'message', 'pageKey', 'requestId'].sort());
            assert.equal(payload.pageKey, 'targets.achievement');
            assert.ok(payload.contextRevision && payload.requestId);
            assert.match(payload.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
            assert.match(payload.contextRevision, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
            if (state.mode === 'send-error') return json({ message: 'Synthetic unavailable reply' }, 503);
            if (state.mode === 'denied') return json({ message: 'Synthetic role denial' }, 403);
            if (state.mode === 'expired') return json({ message: 'Chat expired' }, 404);
            if (state.mode === 'offline') return route.abort('internetdisconnected');
            const key = `${state.currentUser.id}:${scopeKey(payload.pageKey, payload.filters)}`;
            const list = state.stores.get(key) || [];
            let saved = list.find((entry) => entry.conversation.id === payload.conversationId);
            if (!saved) {
                const id = `synthetic-${state.nextId++}`;
                saved = { conversation: { id, pageKey: payload.pageKey, title: payload.message, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), expiresAt: state.expiry || future() }, messages: [] };
                state.stores.set(key, [saved, ...list]);
            }
            const summary = state.mode === 'late' ? 'Obsolete reply from the previous report view.' : 'Your current report supports a practical daily sales plan.';
            saved.messages.push({ id: `${payload.requestId}-user`, role: 'user', content: payload.message, createdAt: new Date().toISOString() }, assistantMessage(payload.requestId, summary));
            const response = { ...saved, contextRevision: payload.contextRevision };
            if (state.mode === 'late') {
                state.delayed = async () => { try { await json(response); } catch { /* Browser cancelled the obsolete request. */ } };
                return;
            }
            return json(response);
        }
        if (url.pathname.startsWith('/api/ai/conversations')) {
            const pageKey = url.searchParams.get('pageKey');
            const filters = JSON.parse(url.searchParams.get('filters') || '{}');
            const key = `${state.currentUser.id}:${scopeKey(pageKey, filters)}`;
            if (state.seedHistory && !state.seeded) {
                state.seeded = true;
                state.stores.set(key, Array.from({ length: 18 }, (_, index) => {
                    const id = `saved-${index}`;
                    return { conversation: { id, pageKey, title: index ? `Earlier report chat ${index}` : 'Planning for the current report', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), expiresAt: future() }, messages: [assistantMessage(id)] };
                }));
            }
            const list = (state.stores.get(key) || []).filter((entry) => Date.parse(entry.conversation.expiresAt) > Date.now());
            const id = url.pathname.split('/')[4];
            if (request.method() === 'DELETE') {
                if (state.mode === 'delete-error') return json({ message: 'Synthetic delete failure' }, 503);
                state.stores.set(key, list.filter((entry) => entry.conversation.id !== id));
                return route.fulfill({ status: 204 });
            }
            assert.equal(request.method(), 'GET');
            if (state.mode === 'history-error' && !id) return json({ message: 'Synthetic history unavailable' }, 503);
            if (id) {
                const saved = list.find((entry) => entry.conversation.id === id);
                return saved ? json(saved) : json({ message: 'Chat expired' }, 404);
            }
            const requestedPage = Number(url.searchParams.get('page')) || 1;
            return json({ conversations: list.slice((requestedPage - 1) * 15, requestedPage * 15).map((entry) => entry.conversation), pagination: { page: requestedPage, perPage: 15, total: list.length, pages: Math.ceil(list.length / 15) } });
        }
        assert.equal(request.method(), 'GET', `Unexpected non-AI mutation: ${request.method()} ${url.pathname}`);
        return json(roleEnvelope());
    });
    await page.goto(`${base}${user.role === 'vendor' ? '/vendor/dashboard' : initialPath}`, { waitUntil: 'domcontentloaded' });
    if (user.role !== 'vendor') await page.getByRole('button', { name: /^Ask AI about/ }).waitFor();
    return { context, page, state };
}

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
    const report = { widths: [], checks: [], screenshots: [] };
    try {
        const { context, page, state } = await fixture(browser);
        const launcher = () => page.getByRole('button', { name: 'Ask AI about this page: Achievement' });
        // WCAG 2.1 AA SC 2.5.3: the accessible name must contain the visible label.
        const launcherText = (await launcher().innerText()).replace(/\s+/g, ' ').trim();
        const launcherName = await launcher().getAttribute('aria-label');
        for (const word of launcherText.split(' ')) {
            assert.ok(launcherName.toLowerCase().includes(word.toLowerCase()),
                `accessible name "${launcherName}" must contain visible word "${word}"`);
        }
        const drawer = () => page.getByRole('dialog', { name: 'Sunaar AI', exact: true });
        await launcher().click();
        await drawer().getByText('Your saved target plan is ready.', { exact: true }).waitFor();
        report.checks.push('First opening resumes latest same-context chat.');
        await drawer().locator('summary').click();
        await drawer().getByText('Remaining target', { exact: true }).waitFor();
        assert.equal(await drawer().getByText('Unreferenced evidence must stay hidden').count(), 0);
        await drawer().getByText(/Source synced/).waitFor();
        assert.equal(await drawer().locator('[title="₹10,00,000.00"]').count(), 1);
        assert.equal(await drawer().locator('[title="₹18,000.00"]').count(), 1);
        report.checks.push('Only referenced sources/calculations render, with sync date and full-value money labels.');
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            const geometry = await drawer().evaluate((surface) => {
                const rect = surface.getBoundingClientRect();
                const overflow = [...surface.querySelectorAll('*')].filter((element) => {
                    const box = element.getBoundingClientRect();
                    return box.width > 0 && box.left < rect.left - 1 || box.right > rect.right + 1;
                }).map((element) => element.className).slice(0, 5);
                const buttons = [...surface.querySelectorAll('button, summary')].filter((element) => element.getClientRects().length && !element.closest('[inert]'))
                    .map((element) => ({ label: element.getAttribute('aria-label') || element.textContent.trim(), height: element.getBoundingClientRect().height }));
                return { left: rect.left, right: rect.right, bottom: rect.bottom, documentWidth: document.documentElement.scrollWidth, viewport: innerWidth, overflow, smallTargets: buttons.filter((button) => button.height < 43.5), font: getComputedStyle(surface).fontFamily };
            });
            assert.ok(geometry.left >= -1 && geometry.right <= width + 1, `Drawer bounds at ${width}: ${JSON.stringify(geometry)}`);
            assert.ok(geometry.documentWidth <= width + 1, `Page overflow at ${width}: ${JSON.stringify(geometry)}`);
            assert.deepEqual(geometry.overflow, [], `Drawer descendant overflow at ${width}`);
            if (width < 768) assert.deepEqual(geometry.smallTargets, [], `Small touch targets at ${width}`);
            assert.match(geometry.font, /Oswald/);
            report.widths.push({ width, ...geometry });
            if ([360, 768, 1440].includes(width)) {
                const filename = path.join(output, `ai-answer-${width}.png`);
                await page.screenshot({ path: filename });
                report.screenshots.push(filename);
            }
        }
        assert.equal(await drawer().locator('.ai-chat-message').first().evaluate((element) => getComputedStyle(element).animationName), 'none');
        await page.setViewportSize({ width: 360, height: 520 });
        await drawer().getByLabel('Your question', { exact: true }).focus();
        await page.waitForFunction(() => Math.abs(document.querySelector('.ai-assistant-drawer').getBoundingClientRect().height - visualViewport.height) < 2);
        const composerBounds = await drawer().locator('.ai-chat-composer').evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom, viewport: visualViewport.height };
        });
        assert.ok(composerBounds.top >= 0 && composerBounds.bottom <= composerBounds.viewport + 1, 'Composer remains within the reduced visible viewport');
        for (let index = 0; index < 18; index++) {
            await page.keyboard.press('Tab');
            assert.equal(await drawer().evaluate((element) => element.contains(document.activeElement)), true, 'Keyboard focus stays inside the chat drawer');
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        report.checks.push('Reduced motion removes message animation; 360×520 visible viewport retains composer; keyboard focus is trapped in the drawer.');
        await drawer().getByRole('button', { name: 'Recent chats', exact: true }).click();
        await drawer().getByText('Records:', { exact: false }).waitFor();
        await drawer().getByRole('button', { name: 'Next page', exact: true }).click();
        await drawer().getByText('Earlier report chat 15', { exact: true }).waitFor();
        await drawer().getByRole('button', { name: 'Delete chat: Earlier report chat 15', exact: true }).click();
        const confirmation = page.getByRole('alertdialog');
        await confirmation.getByRole('button', { name: 'Cancel', exact: true }).waitFor();
        assert.equal(await confirmation.getByRole('button', { name: 'Cancel', exact: true }).evaluate((element) => element === document.activeElement), true);
        state.mode = 'delete-error';
        await confirmation.getByRole('button', { name: 'Delete chat', exact: true }).click();
        await confirmation.getByText('The chat could not be deleted. Try again.', { exact: true }).waitFor();
        state.mode = 'normal';
        await confirmation.getByRole('button', { name: 'Delete chat', exact: true }).click();
        await confirmation.waitFor({ state: 'hidden' });
        await drawer().getByText('Chat deleted.', { exact: true }).waitFor();
        report.checks.push('Canonical 15-chat history pagination; deletion confirms, preserves error, and retries successfully.');
        await drawer().getByRole('button', { name: 'New chat', exact: true }).click();
        await drawer().getByText('Let’s work through this page.', { exact: true }).waitFor();
        await drawer().getByLabel('Your question', { exact: true }).fill('Explain the plan in Hindi.');
        await page.keyboard.press('Escape');
        await drawer().waitFor({ state: 'hidden' });
        assert.equal(await launcher().evaluate((element) => element === document.activeElement), true, 'Escape restores launcher focus');
        await launcher().click();
        assert.equal(await drawer().getByLabel('Your question', { exact: true }).inputValue(), 'Explain the plan in Hindi.');
        const sendsBeforeComposition = state.sendCalls.length;
        await drawer().getByLabel('Your question', { exact: true }).dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
        assert.equal(state.sendCalls.length, sendsBeforeComposition, 'IME composition Enter never sends');
        await drawer().getByLabel('Your question', { exact: true }).focus();
        await page.keyboard.press('End');
        await page.keyboard.press('Shift+Enter');
        assert.match(await drawer().getByLabel('Your question', { exact: true }).inputValue(), /\n$/);
        assert.equal(state.sendCalls.length, sendsBeforeComposition, 'Shift+Enter creates a newline without sending');
        state.mode = 'send-error';
        await drawer().getByRole('button', { name: 'Send question', exact: true }).click();
        await drawer().getByText('The reply could not be completed. Your question is still here; try again.', { exact: true }).waitFor();
        state.mode = 'normal';
        await drawer().getByRole('button', { name: 'Try again', exact: true }).click();
        await drawer().getByText('Your current report supports a practical daily sales plan.', { exact: true }).waitFor();
        assert.equal(state.sendCalls.at(-1).requestId, state.sendCalls.at(-2).requestId, 'Retry keeps the same request id');
        assert.equal(await drawer().getByLabel('Your question', { exact: true }).inputValue(), '');
        const storedKeys = await page.evaluate(() => Object.keys(localStorage));
        assert.equal(storedKeys.some((key) => /chat|assistant/i.test(key)), false, 'Chats never persist in browser storage');
        report.checks.push('New chat is explicit; close/reopen preserves draft; Escape restores focus; retry is idempotent; no browser chat storage.');
        report.checks.push('IME composition Enter is ignored and Shift+Enter inserts a newline.');
        await drawer().getByLabel('Your question', { exact: true }).fill('Wait for the old report.');
        state.mode = 'late';
        await drawer().getByRole('button', { name: 'Send question', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.ai-chat-thinking'));
        await page.keyboard.press('Escape');
        const monthInput = page.getByLabel('Select month', { exact: true });
        const currentMonth = await monthInput.inputValue();
        const [year, month] = currentMonth.split('-').map(Number);
        const previous = new Date(year, month - 2, 1);
        const previousMonth = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
        await monthInput.fill(previousMonth);
        state.mode = 'normal';
        await launcher().click();
        await drawer().getByText('Let’s work through this page.', { exact: true }).waitFor();
        assert.ok(state.delayed, 'Late reply is waiting in the fixture');
        await state.delayed();
        await delay(100);
        assert.equal(await drawer().getByText('Obsolete reply from the previous report view.', { exact: true }).count(), 0);
        assert.equal(await drawer().getByText('Your saved target plan is ready.', { exact: true }).count(), 0);
        report.checks.push('Changing report filters clears history/draft and rejects an older in-flight answer.');
        state.expiry = new Date(Date.now() + 1400).toISOString();
        await drawer().getByLabel('Your question', { exact: true }).fill('Check chat expiry.');
        await drawer().getByRole('button', { name: 'Send question', exact: true }).click();
        await drawer().getByText('Your current report supports a practical daily sales plan.', { exact: true }).waitFor();
        state.mode = 'late';
        await drawer().getByLabel('Your question', { exact: true }).fill('This reply must be cancelled when the chat expires.');
        await drawer().getByRole('button', { name: 'Send question', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.ai-chat-thinking'));
        await drawer().getByText('This chat has expired and was removed. Start a new chat.', { exact: true }).waitFor();
        await state.delayed();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await drawer().getByText('Your current report supports a practical daily sales plan.', { exact: true }).count(), 0);
        assert.equal(await drawer().getByText('Obsolete reply from the previous report view.', { exact: true }).count(), 0);
        report.checks.push('Server expiresAt clears active chat from memory, cancels a pending send and rejects its late reply.');
        assert.deepEqual(state.errors, []);
        await context.close();

        const setup = await fixture(browser, { configured: false, seedHistory: false });
        await setup.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await setup.page.getByText('AI is being prepared', { exact: true }).waitFor();
        assert.equal(await setup.page.getByLabel('Your question', { exact: true }).count(), 0);
        const setupScreenshot = path.join(output, 'ai-setup-390.png');
        await setup.page.screenshot({ path: setupScreenshot });
        report.screenshots.push(setupScreenshot);
        assert.deepEqual(setup.state.errors, []);
        await setup.context.close();
        report.checks.push('Missing Gemini key has a friendly setup state and no enabled composer.');

        const failedHistory = await fixture(browser, { seedHistory: false });
        failedHistory.state.mode = 'history-error';
        await failedHistory.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await failedHistory.page.getByText('Your chats could not be loaded. Try again.', { exact: true }).waitFor();
        await failedHistory.page.getByRole('button', { name: 'Start a new chat', exact: true }).click();
        failedHistory.state.mode = 'denied';
        await failedHistory.page.getByLabel('Your question', { exact: true }).fill('A role-scoped question');
        await failedHistory.page.getByRole('button', { name: 'Send question', exact: true }).click();
        await failedHistory.page.getByText('You do not have access to this chat or its page data.', { exact: true }).waitFor();
        assert.deepEqual(failedHistory.state.errors, []);
        await failedHistory.context.close();
        report.checks.push('History failure permits deliberate New chat; denied requests show no answer.');

        for (const mode of ['denied', 'expired']) {
            const blocked = await fixture(browser);
            await blocked.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
            await blocked.page.getByText('Your saved target plan is ready.', { exact: true }).waitFor();
            blocked.state.mode = mode;
            await blocked.page.getByLabel('Your question', { exact: true }).fill('Recheck this saved report.');
            await blocked.page.getByRole('button', { name: 'Send question', exact: true }).click();
            await blocked.page.getByText(mode === 'denied' ? 'You do not have access to this chat or its page data.' : 'This chat is no longer available. Chats are automatically deleted after 7 days.', { exact: true }).waitFor();
            assert.equal(await blocked.page.locator('.ai-chat-message').count(), 0, `${mode} clears all loaded messages`);
            assert.equal(await blocked.page.locator('.ai-chat-history__list').count(), 0, `${mode} clears loaded history`);
            if (mode === 'denied') {
                assert.equal(await blocked.page.getByLabel('Your question', { exact: true }).count(), 0);
                assert.equal(await blocked.page.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
            }
            assert.deepEqual(blocked.state.errors, []);
            await blocked.context.close();
        }
        report.checks.push('403 denial and expired-chat 404 clear previously loaded messages/history; denied composer and retry are removed.');

        const fallback = await fixture(browser, { seedHistory: false, uuidFallback: true });
        await fallback.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await fallback.page.getByText('Let’s work through this page.', { exact: true }).waitFor();
        await fallback.page.getByLabel('Your question', { exact: true }).fill('Create a safe request identifier.');
        await fallback.page.getByRole('button', { name: 'Send question', exact: true }).click();
        await fallback.page.getByText('Your current report supports a practical daily sales plan.', { exact: true }).waitFor();
        assert.equal(await fallback.page.evaluate(() => typeof crypto.randomUUID), 'undefined');
        assert.deepEqual(fallback.state.errors, []);
        await fallback.context.close();
        report.checks.push('Browsers without crypto.randomUUID use secure RFC4122v4 request and context identifiers.');

        const switched = await fixture(browser);
        await switched.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await switched.page.getByText('Your saved target plan is ready.', { exact: true }).waitFor();
        await switched.page.evaluate(() => {
            window.__aiActorAudit = { changed: false, staleFrames: 0, changedFrames: 0, running: true };
            const audit = () => {
                const state = window.__aiActorAudit;
                if (document.querySelector('.sb-user-name')?.textContent === 'Second Preview Actor') state.changed = true;
                if (state.changed) {
                    state.changedFrames++;
                    if ([...document.querySelectorAll('.ai-chat-message__text')].some((element) => element.textContent.includes('Your saved target plan is ready.'))) state.staleFrames++;
                }
                if (state.running) requestAnimationFrame(audit);
            };
            requestAnimationFrame(audit);
        });
        switched.state.currentUser = { ...STAFF, id: 999994, full_name: 'Second Preview Actor', branch_ids: [26] };
        await switched.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await switched.page.waitForFunction(() => window.__aiActorAudit.changedFrames >= 3);
        assert.equal(await switched.page.evaluate(() => { window.__aiActorAudit.running = false; return window.__aiActorAudit.staleFrames; }), 0, 'Actor change never paints another account’s messages');
        assert.equal(await switched.page.getByRole('dialog', { name: 'Sunaar AI', exact: true }).count(), 0, 'Actor change closes the panel');
        await switched.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await switched.page.getByText('Let’s work through this page.', { exact: true }).waitFor();
        assert.equal(await switched.page.locator('.ai-chat-message').count(), 0);
        assert.deepEqual(switched.state.errors, []);
        await switched.context.close();
        report.checks.push('Account/branch-scope change shows zero frames of prior chat, closes the drawer and starts an isolated conversation context.');

        const crm = await fixture(browser, { seedHistory: false, initialPath: '/crm/customer/25/preview' });
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440]) {
            await crm.page.setViewportSize({ width, height: 900 });
            await crm.page.getByRole('heading', { name: 'Preview Customer With A Long Name', exact: true }).waitFor();
            const headerGeometry = await crm.page.locator('.shell-topbar').evaluate((header) => {
                const rect = header.getBoundingClientRect();
                const controls = [...header.querySelectorAll('button')].filter((element) => element.getBoundingClientRect().width).map((element) => ({ label: element.getAttribute('aria-label'), ...Object.fromEntries(['left', 'right', 'top', 'bottom', 'width', 'height'].map((key) => [key, element.getBoundingClientRect()[key]])) }));
                return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, controls, pageWidth: document.documentElement.scrollWidth };
            });
            assert.ok(headerGeometry.pageWidth <= width + 1);
            for (let index = 0; index < headerGeometry.controls.length; index++) {
                const control = headerGeometry.controls[index];
                assert.ok(control.left >= headerGeometry.left && control.right <= headerGeometry.right + 1 && control.top >= 0 && control.bottom <= headerGeometry.bottom + 1, `CRM header control bounds at ${width}: ${JSON.stringify(control)}`);
                if (width < 768) assert.ok(control.width >= 43.5 && control.height >= 43.5, 'Header controls maintain mobile touch size');
                for (const other of headerGeometry.controls.slice(index + 1)) assert.ok(control.right <= other.left || other.right <= control.left, `Header controls do not collide at ${width}`);
            }
            await crm.page.getByRole('button', { name: 'Purchases', exact: true }).click();
            await crm.page.getByRole('button', { name: 'Overview', exact: true }).click();
            const details = crm.page.locator('.customer360-opportunity-table').getByRole('button', { name: /source details/i }).first();
            await details.click();
            assert.equal(await details.getAttribute('aria-expanded'), 'true');
            await details.click();
            await crm.page.evaluate(() => scrollTo(0, 0));
            if ([360, 1440].includes(width)) {
                const filename = path.join(output, `ai-crm-header-${width}.png`);
                await crm.page.screenshot({ path: filename });
                report.screenshots.push(filename);
            }
        }
        await crm.page.getByRole('button', { name: 'Ask AI about this page: Customer Profile' }).click();
        await crm.page.getByText('Page help', { exact: true }).waitFor();
        await crm.page.getByText('Page guidance only. Live data analysis is not enabled on this page yet.', { exact: true }).waitFor();
        const crmHistory = crm.state.requests.find((request) => request.path === '/api/ai/conversations');
        assert.ok(crmHistory, 'Guidance route loads its own context history');
        assert.equal(crmHistory.params.pageKey, 'crm.customer');
        assert.deepEqual(JSON.parse(crmHistory.params.filters), { routeParams: { '*': '25/preview' } });
        assert.deepEqual(crm.state.errors, []);
        await crm.context.close();
        report.checks.push('CRM long-title header at seven widths preserves menu, 44px AI control and sign-out; Purchases/detail actions remain clickable; customer chat clearly shows page-help mode.');

        const mobile = await fixture(browser, { seedHistory: false, touch: true });
        await mobile.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).tap();
        await mobile.page.getByText('Let’s work through this page.', { exact: true }).waitFor();
        assert.equal(await mobile.page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches), true);
        await mobile.page.getByLabel('Your question', { exact: true }).fill('A mobile touch question.');
        await mobile.page.getByRole('button', { name: 'Send question', exact: true }).tap();
        await mobile.page.getByText('Your current report supports a practical daily sales plan.', { exact: true }).waitFor();
        assert.deepEqual(mobile.state.errors, []);
        await mobile.context.close();
        report.checks.push('Coarse-pointer touch emulation opens chat and sends a question without hover.');

        /* Positive control for Enter-to-send. The IME and Shift+Enter cases only
           assert that nothing was sent, so both would still pass if the key
           handler were deleted outright. Kept in its own fixture so the extra
           message cannot disturb the main conversation's assertions. */
        const enter = await fixture(browser, { seedHistory: false });
        await enter.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await enter.page.getByText('Let’s work through this page.', { exact: true }).waitFor();
        await enter.page.getByLabel('Your question', { exact: true }).fill('Enter alone must send this question.');
        const beforeEnter = enter.state.sendCalls.length;
        await enter.page.keyboard.press('Enter');
        for (let waited = 0; enter.state.sendCalls.length === beforeEnter && waited < 20000; waited += 100) await delay(100);
        assert.equal(enter.state.sendCalls.length, beforeEnter + 1, 'a plain Enter sends the question');
        assert.equal(enter.state.sendCalls.at(-1).message, 'Enter alone must send this question.');
        assert.deepEqual(enter.state.errors, []);
        await enter.context.close();
        report.checks.push('Enter alone sends the question, proving the key handler exists.');

        /* Super-admin model picker. The catalogue is served by the backend, so
           the key never reaches the browser; a non-super-admin must not see the
           control at all. Checked at the narrowest supported width so the new
           section cannot introduce horizontal overflow. */
        const model = await fixture(browser, { configured: false, seedHistory: false, manageModel: true });
        await model.page.setViewportSize({ width: 360, height: 720 });
        await model.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await model.page.getByText('AI is being prepared', { exact: true }).waitFor();
        const modelField = model.page.getByLabel('Gemini model', { exact: true });
        await modelField.waitFor();
        assert.ok(model.state.modelCalls > 0, 'the model list is fetched from the server');
        const modelBody = await model.page.evaluate(() => ({
            scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth,
            key: document.body.innerHTML.includes('AIza') || document.body.innerHTML.includes('GEMINI_API_KEY'),
        }));
        assert.ok(modelBody.scroll <= modelBody.client + 1, 'the model picker adds no horizontal overflow at 360px');
        assert.equal(modelBody.key, false, 'no provider key or key name is ever rendered');
        const saveButton = model.page.getByRole('button', { name: 'Use this model', exact: true });
        assert.equal(await saveButton.isDisabled(), true, 'saving is disabled until a different model is chosen');
        for (const control of [modelField, saveButton, model.page.getByRole('button', { name: 'Refresh list', exact: true })]) {
            const box = await control.boundingBox();
            assert.ok(box && box.height >= 44, 'model controls meet the 44px touch target');
        }
        const modelShot = path.join(output, 'ai-model-picker-360.png');
        await model.page.screenshot({ path: modelShot });
        report.screenshots.push(modelShot);
        await model.page.setViewportSize({ width: 1440, height: 900 });
        const modelShotWide = path.join(output, 'ai-model-picker-1440.png');
        await model.page.screenshot({ path: modelShotWide });
        report.screenshots.push(modelShotWide);
        await model.context.close();
        report.checks.push('Super Admin model picker loads the server-served catalogue at 360px with 44px targets, no overflow and no key in the DOM.');

        // A non-super-admin never receives canManageModel and must see no picker.
        const noModel = await fixture(browser, { configured: false, seedHistory: false });
        await noModel.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await noModel.page.getByText('AI is being prepared', { exact: true }).waitFor();
        assert.equal(await noModel.page.getByLabel('Gemini model', { exact: true }).count(), 0, 'no model picker without canManageModel');
        assert.equal(noModel.state.modelCalls, 0, 'a non-administrator never requests the model list');
        await noModel.context.close();
        report.checks.push('Without canManageModel the picker is absent and the model list is never requested.');

        const offline = await fixture(browser, { seedHistory: false });
        await offline.page.getByRole('button', { name: 'Ask AI about this page: Achievement' }).click();
        await offline.page.getByText('Let’s work through this page.', { exact: true }).waitFor();
        await offline.page.getByLabel('Your question', { exact: true }).fill('Preserve this question while offline.');
        offline.state.mode = 'offline';
        await offline.context.setOffline(true);
        await offline.page.getByRole('button', { name: 'Send question', exact: true }).click();
        await offline.page.getByText('You are offline. Reconnect, then try again. Your question is still here.', { exact: true }).waitFor();
        assert.equal(await offline.page.getByLabel('Your question', { exact: true }).inputValue(), 'Preserve this question while offline.');
        await offline.context.setOffline(false);
        offline.state.mode = 'normal';
        await offline.page.getByRole('button', { name: 'Try again', exact: true }).click();
        await offline.page.getByText('Your current report supports a practical daily sales plan.', { exact: true }).waitFor();
        assert.deepEqual(offline.state.errors, []);
        await offline.context.close();
        report.checks.push('Offline failure keeps the question and retry succeeds after reconnection.');

        const vendor = await fixture(browser, { user: { id: 999993, role: 'vendor', account_type: 'vendor', full_name: 'Synthetic Vendor', role_display: 'Vendor' }, seedHistory: false });
        await vendor.page.getByRole('button', { name: 'Sign out', exact: true }).waitFor();
        assert.equal(await vendor.page.locator('.ai-assistant-launcher').count(), 0);
        assert.equal(vendor.state.requests.filter((request) => request.path.startsWith('/api/ai/')).length, 0);
        assert.deepEqual(vendor.state.errors, []);
        await vendor.context.close();
        report.checks.push('Vendor portal neither renders AI controls nor calls AI endpoints.');
        report.passed = true;
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } catch (error) {
        report.passed = false;
        report.error = error.stack || String(error);
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
        throw error;
    } finally { await browser.close(); }
})().catch((error) => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
