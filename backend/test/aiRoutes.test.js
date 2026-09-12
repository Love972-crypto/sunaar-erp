import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createAiRouter } from '../src/routes/ai.routes.js';
import { createRequireAiActor } from '../src/middleware/aiActor.middleware.js';
import { createAiAssistant } from '../src/services/aiAssistant.service.js';

const claims = { sub: 4, account_type: 'employee', role: 'user', branch_ids: [2], emp_code: '17' };
const normalized = { contextKey: 'a'.repeat(64), filters: { month: '2026-09' } };
const chatBody = { pageKey: 'targets.achievement', filters: normalized.filters, contextRevision: 'revision', message: 'Help with my target.', requestId: 'test-request' };

const fixture = async (options = {}) => {
    const app = express();
    app.use(express.json());
    const checked = [];
    const auth = (req, res, next) => {
        if (!req.headers.authorization) return res.status(401).json({ message: 'Sign in.' });
        req.user = { ...claims, sub: Number(req.headers['x-test-account'] || claims.sub) };
        next();
    };
    const actor = createRequireAiActor({ findAccount: async (type, id) => {
        checked.push([type, id]);
        return { ...claims, id, is_active: true, ...(options.accountPatch || {}) };
    } });
    app.use('/api/ai', createAiRouter({
        auth, actor,
        listPages: async () => [{ pageKey: 'targets.achievement', title: 'Achievement' }],
        providerStatus: () => ({ enabled: true, configured: false, available: false }),
        normalizeContext: async () => normalized,
        assistant: { chat: async ({ actor: current, body }) => ({ conversation: { id: 'chat' }, messages: [], contextRevision: body.contextRevision, account: current.sub }) },
        ...options.router,
    }));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
        checked,
        request: (path, init = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/ai${path}`, {
            ...init, headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json', ...init.headers },
        }),
        close: () => new Promise((resolve) => server.close(resolve)),
    };
};

test('status reports unconfigured setup and retention without touching chat storage', async () => {
    const server = await fixture({ router: { getStorage: () => assert.fail('status must not query chat history') } });
    try {
        const response = await server.request('/status');
        assert.equal(response.status, 200);
        assert.match(response.headers.get('cache-control'), /no-store/);
        assert.equal((await response.json()).retentionDays, 7);
        assert.deepEqual(server.checked, [['employee', 4]]);
    } finally { await server.close(); }
});

test('disabled current accounts are denied on history/status before application handlers', async () => {
    const server = await fixture({ accountPatch: { is_active: false } });
    try {
        const response = await server.request('/status');
        assert.equal(response.status, 403);
        assert.equal((await response.json()).code, 'AI_ACCOUNT_DISABLED');
    } finally { await server.close(); }
});

test('chat without a provider key returns configuration error before reading evidence or storage', async () => {
    const assistant = createAiAssistant({
        env: {}, normalizeContext: async () => normalized,
        buildContext: () => assert.fail('missing key must not retrieve business data'),
        storage: { findAiExchange: () => assert.fail('missing key must not query missing history schema') },
    });
    const server = await fixture({ router: { assistant } });
    try {
        const response = await server.request('/chat', { method: 'POST', body: JSON.stringify(chatBody) });
        assert.equal(response.status, 503);
        assert.equal((await response.json()).code, 'AI_NOT_CONFIGURED');
    } finally { await server.close(); }
});

test('chat throttling isolates different accounts sharing the same network', async () => {
    const server = await fixture();
    try {
        for (let i = 0; i < 30; i++) {
            const response = await server.request('/chat', { method: 'POST', body: JSON.stringify(chatBody) });
            assert.equal(response.status, 200);
            await response.json();
        }
        const denied = await server.request('/chat', { method: 'POST', body: JSON.stringify(chatBody) });
        assert.equal(denied.status, 429);
        assert.ok(Number(denied.headers.get('retry-after')) > 0);
        assert.equal((await denied.json()).code, 'AI_RATE_LIMITED');
        const colleague = await server.request('/chat', { method: 'POST', headers: { 'x-test-account': '5' }, body: JSON.stringify(chatBody) });
        assert.equal(colleague.status, 200);
        assert.equal((await colleague.json()).account, 5);
    } finally { await server.close(); }
});

test('history operations use server-normalized scope and never client account authority', async () => {
    let received;
    const store = { listAiConversations: async (args) => { received = args; return { conversations: [], pagination: { page: 1, perPage: 15, total: 0, pages: 1 } }; } };
    const server = await fixture({ router: { getStorage: async () => store } });
    try {
        const query = new URLSearchParams({ pageKey: 'targets.achievement', filters: JSON.stringify(normalized.filters), account_id: '999', role: 'super_admin' });
        const response = await server.request(`/conversations?${query}`);
        assert.equal(response.status, 200);
        assert.equal(received.actor.sub, 4);
        assert.equal(received.actor.role, 'user');
        assert.equal(received.contextKey, normalized.contextKey);
        assert.equal((await response.json()).pagination.perPage, 15);
        const invalid = await server.request('/conversations?pageKey=targets.achievement&filters=%7Bbad');
        assert.equal(invalid.status, 422);
    } finally { await server.close(); }
});

test('fresh team scope hides previous conversation titles and denies history after an RSO transfer', async () => {
    let key = 'old-team';
    const query = new URLSearchParams({ pageKey: 'targets.achievement', filters: JSON.stringify(normalized.filters) });
    const oldConversation = { id: 'old-chat', title: 'Old subordinate discussion' };
    const store = {
        listAiConversations: async ({ contextKey }) => ({ conversations: contextKey === 'old-team' ? [oldConversation] : [], pagination: { page: 1, perPage: 15, total: contextKey === 'old-team' ? 1 : 0, pages: 1 } }),
        getAiConversation: async ({ contextKey }) => {
            if (contextKey !== 'old-team') throw Object.assign(new Error('This chat is unavailable.'), { expose: true, status: 404, code: 'AI_CHAT_NOT_FOUND' });
            return { conversation: oldConversation, messages: [{ role: 'assistant', content: 'Old RSO evidence.' }] };
        },
    };
    const server = await fixture({ router: {
        getStorage: async () => store,
        normalizeContext: async () => ({ ...normalized, contextKey: key }),
    } });
    try {
        const before = await server.request(`/conversations?${query}`);
        assert.equal((await before.json()).conversations.length, 1);
        key = 'new-team';
        const list = await server.request(`/conversations?${query}`);
        const body = await list.json();
        assert.deepEqual(body.conversations, []);
        assert.doesNotMatch(JSON.stringify(body), /subordinate|Old RSO/);
        const detail = await server.request(`/conversations/old-chat?${query}`);
        assert.equal(detail.status, 404);
        assert.doesNotMatch(JSON.stringify(await detail.json()), /Old RSO/);
    } finally { await server.close(); }
});

/* A provider outage must not spend the user's question budget. Failed attempts
   previously counted, so a handful of 5xx responses locked a user out for ten
   minutes without ever producing an answer. */
test('server failures do not consume the question budget, client errors still do', async () => {
    let mode = 'fail';
    const assistant = { chat: async () => {
        if (mode === 'fail') throw Object.assign(new Error('Provider down.'), { status: 503, code: 'AI_PROVIDER_UNAVAILABLE', expose: true });
        return { conversation: { id: 'c1' }, messages: [], contextRevision: 'r1' };
    } };
    const server = await fixture({ router: { assistant } });
    try {
        // Far more 5xx responses than the window allows: none may be counted.
        for (let i = 0; i < 40; i++) {
            const response = await server.request('/chat', { method: 'POST', body: JSON.stringify(chatBody) });
            assert.equal(response.status, 503);
            await response.json();
        }
        mode = 'ok';
        const recovered = await server.request('/chat', { method: 'POST', body: JSON.stringify(chatBody) });
        assert.equal(recovered.status, 200, 'the user is not locked out by provider failures');
        await recovered.json();
    } finally { await server.close(); }

    // A client error is still counted, so malformed spam cannot bypass the cap.
    const rejecting = { chat: async () => {
        throw Object.assign(new Error('Enter a question.'), { status: 422, code: 'AI_INVALID_MESSAGE', expose: true });
    } };
    const spam = await fixture({ router: { assistant: rejecting } });
    try {
        let denied = null;
        for (let i = 0; i < 40 && !denied; i++) {
            const response = await spam.request('/chat', { method: 'POST', body: JSON.stringify(chatBody) });
            if (response.status === 429) denied = response; else assert.equal(response.status, 422);
            await response.json();
        }
        assert.ok(denied, 'rejected client requests still consume the budget');
    } finally { await spam.close(); }
});
