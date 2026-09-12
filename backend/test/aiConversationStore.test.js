import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiConversationStore, AI_RETENTION_DAYS, AI_MAX_MESSAGES } from '../src/services/aiConversationStore.service.js';

const actor = { sub: 41, account_type: 'employee', role: 'user', branch_ids: [5], emp_code: '41' };
const contextKey = 'a'.repeat(64);
const conversationId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const conversation = {
    id: conversationId, page_key: 'targets.achievement', title: 'Explain this target',
    created_at: '2026-09-11T05:00:00Z', updated_at: '2026-09-14T05:00:00Z', expires_at: '2026-09-18T05:00:00Z',
};
const args = { actor, contextKey, conversationId, requestId, userMessage: 'Explain this target',
    expectedMessageCount: 2,
    pageKey: 'targets.achievement', answer: { summary: 'The source is incomplete.', steps: [], encouragement: '', evidenceIds: [], calculationIds: [] } };

const scriptedDb = (steps) => {
    const calls = [];
    let released = 0;
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        const step = steps.shift();
        assert.ok(step, `Unexpected SQL: ${sql}`);
        if (step.match) assert.match(sql, step.match);
        step.inspect?.(sql, params);
        if (step.error) throw step.error;
        return step.result || { rows: [], rowCount: 0 };
    };
    const client = { query, release: () => { released += 1; } };
    return { query, connect: async () => client, calls, get released() { return released; }, complete: () => assert.equal(steps.length, 0) };
};

test('chat retention is seven days and conversations have a bounded message count', () => {
    assert.equal(AI_RETENTION_DAYS, 7);
    assert.equal(AI_MAX_MESSAGES, 40);
});

test('missing actor, vendor, disabled user and malformed scope never query storage', async () => {
    const db = scriptedDb([]);
    const store = createAiConversationStore(db);
    for (const badActor of [null, { ...actor, role: 'vendor', account_type: 'vendor' }, { ...actor, is_active: false }]) {
        await assert.rejects(store.get({ ...args, actor: badActor }), (error) => error.status === 403);
    }
    await assert.rejects(store.get({ ...args, contextKey: '*' }), (error) => error.code === 'AI_INVALID_CONTEXT');
    await assert.rejects(store.get({ ...args, conversationId: "' OR TRUE" }), (error) => error.code === 'AI_INVALID_ID');
    assert.equal(db.calls.length, 0);
});

test('history enforces account type, account id, context and expiry before returning messages', async () => {
    const db = scriptedDb([{
        match: /SELECT \* FROM integrations\.ai_conversations/,
        inspect: (sql, params) => {
            assert.match(sql, /account_type=\$2 AND account_id=\$3 AND context_key=\$4/);
            assert.match(sql, /expires_at > clock_timestamp\(\)/);
            assert.deepEqual(params, [conversationId, 'employee', 41, contextKey]);
        },
    }]);
    await assert.rejects(createAiConversationStore(db).get(args), (error) => error.status === 404);
    db.complete();
});

test('a replay with changed context or question is rejected without exposing chat history', async () => {
    for (const row of [{ id: conversationId, context_key: 'b'.repeat(64), content: args.userMessage },
        { id: conversationId, context_key: contextKey, content: 'Different question' }]) {
        const db = scriptedDb([{ result: { rows: [row] } }]);
        await assert.rejects(createAiConversationStore(db).find(args), (error) => error.code === 'AI_REQUEST_CONFLICT');
        db.complete();
    }
});

test('successful retry returns the existing exchange without INSERT or provider side effects', async () => {
    const db = scriptedDb([
        { result: { rows: [{ id: conversationId, context_key: contextKey, content: args.userMessage }] } },
        { result: { rows: [conversation] } },
        { result: { rows: [{ id: requestId, role: 'user', content: args.userMessage, created_at: conversation.created_at }] } },
    ]);
    const result = await createAiConversationStore(db).find(args);
    assert.equal(result.conversation.id, conversationId);
    assert.equal(result.messages[0].content, args.userMessage);
    assert.ok(db.calls.every(({ sql }) => !/INSERT|UPDATE|DELETE/.test(sql)));
    db.complete();
});

test('follow-up saves update activity without extending the original expiry', async () => {
    const db = scriptedDb([
        { match: /^BEGIN$/ }, { match: /pg_advisory_xact_lock/ }, { match: /m\.request_id/ },
        { match: /^DELETE/ }, { match: /FOR UPDATE/, result: { rows: [{ id: conversationId }] } },
        { match: /COUNT/, result: { rows: [{ total: 2 }] } },
        { match: /INSERT INTO integrations\.ai_messages/, inspect: (_sql, params) => {
            assert.equal(params[4], 3); assert.equal(params[5], 4);
            assert.equal(params[6], args.userMessage);
        } },
        { match: /^UPDATE/, inspect: (sql) => assert.doesNotMatch(sql, /expires_at\s*=/) },
        { result: { rows: [conversation] } }, { result: { rows: [] } }, { match: /^COMMIT$/ },
    ]);
    const result = await createAiConversationStore(db).save(args);
    assert.equal(result.conversation.expiresAt, '2026-09-18T05:00:00.000Z');
    assert.equal(db.released, 1);
    db.complete();
});

test('an expired or removed conversation cannot be recreated by a late answer', async () => {
    const db = scriptedDb([
        { match: /^BEGIN$/ }, { match: /pg_advisory_xact_lock/ }, { match: /m\.request_id/ },
        { match: /^DELETE/ }, { match: /FOR UPDATE/ }, { match: /^ROLLBACK$/ },
    ]);
    await assert.rejects(createAiConversationStore(db).save(args), (error) => error.code === 'AI_CHAT_NOT_FOUND');
    assert.ok(db.calls.every(({ sql }) => !/^INSERT/.test(sql)));
    assert.equal(db.released, 1);
    db.complete();
});

test('message limit aborts atomically and releases the transaction', async () => {
    const db = scriptedDb([
        { match: /^BEGIN$/ }, { match: /pg_advisory_xact_lock/ }, { match: /m\.request_id/ },
        { match: /^DELETE/ }, { match: /FOR UPDATE/, result: { rows: [{ id: conversationId }] } },
        { match: /COUNT/, result: { rows: [{ total: AI_MAX_MESSAGES }] } }, { match: /^ROLLBACK$/ },
    ]);
    await assert.rejects(createAiConversationStore(db).save({ ...args, expectedMessageCount: AI_MAX_MESSAGES }), (error) => error.code === 'AI_CONVERSATION_FULL');
    assert.equal(db.released, 1);
    db.complete();
});

test('a concurrent answer invalidates stale provider history before appending another turn', async () => {
    const db = scriptedDb([
        { match: /^BEGIN$/ }, { match: /pg_advisory_xact_lock/ }, { match: /m\.request_id/ },
        { match: /^DELETE/ }, { match: /FOR UPDATE/, result: { rows: [{ id: conversationId }] } },
        { match: /COUNT/, result: { rows: [{ total: 4 }] } }, { match: /^ROLLBACK$/ },
    ]);
    await assert.rejects(createAiConversationStore(db).save(args), (error) => error.code === 'AI_CONVERSATION_CHANGED');
    assert.ok(db.calls.every(({ sql }) => !/^INSERT/.test(sql)));
    db.complete();
});

test('cleanup uses the fixed expiry, including the exact boundary, not recent activity', async () => {
    const db = scriptedDb([{
        inspect: (sql, params) => {
            assert.match(sql, /^DELETE FROM integrations\.ai_conversations WHERE expires_at <= clock_timestamp\(\)$/);
            assert.doesNotMatch(sql, /updated_at/);
            assert.deepEqual(params, []);
        }, result: { rows: [], rowCount: 3 },
    }]);
    assert.deepEqual(await createAiConversationStore(db).purgeExpired(), { deleted: 3 });
    db.complete();
});

test('manual deletion requires the same owner and context and uses an atomic lock', async () => {
    const db = scriptedDb([
        { match: /^BEGIN$/ }, { match: /pg_advisory_xact_lock/ },
        { match: /DELETE/, inspect: (sql, params) => {
            assert.match(sql, /account_type=\$2 AND account_id=\$3 AND context_key=\$4/);
            assert.deepEqual(params, [conversationId, 'employee', 41, contextKey]);
        } }, { match: /^ROLLBACK$/ },
    ]);
    await assert.rejects(createAiConversationStore(db).remove(args), (error) => error.status === 404);
    db.complete();
});
