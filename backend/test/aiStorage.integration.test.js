import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomInt } from 'node:crypto';
import { pool } from '../src/config/db.js';
import { createAiConversationStore } from '../src/services/aiConversationStore.service.js';

test('PostgreSQL chat ownership, replay, fixed expiry and cascade deletion', {
    skip: process.env.AI_TEST_DATABASE !== '1',
}, async () => {
    // Explicit opt-in. All synthetic rows and mutations roll back; no ERP accounts are read.
    const client = await pool.connect();
    await client.query('BEGIN');
    const query = async (sql, params) => {
        if (sql === 'BEGIN') return client.query('SAVEPOINT ai_store_operation');
        if (sql === 'COMMIT') return client.query('RELEASE SAVEPOINT ai_store_operation');
        if (sql === 'ROLLBACK') {
            await client.query('ROLLBACK TO SAVEPOINT ai_store_operation');
            return client.query('RELEASE SAVEPOINT ai_store_operation');
        }
        return client.query(sql, params);
    };
    const db = { query, connect: async () => ({ query, release() {} }) };
    const store = createAiConversationStore(db);
    const actor = { sub: 8_000_000_000_000 + randomInt(1_000_000), account_type: 'admin', role: 'super_admin' };
    const contextKey = 'c'.repeat(64);
    const base = { actor, contextKey, pageKey: 'targets.achievement', expectedMessageCount: 0,
        requestId: randomUUID(), userMessage: 'Synthetic storage verification',
        answer: { summary: 'Synthetic verified answer', steps: [], encouragement: '', evidenceIds: [], calculationIds: [] } };
    try {
        const first = await store.save(base);
        const conversationId = first.conversation.id;
        assert.equal(first.messages.length, 2);
        assert.equal(Date.parse(first.conversation.expiresAt) - Date.parse(first.conversation.createdAt), 168 * 3600000);
        const listed = await store.list({ actor, contextKey });
        assert.equal(listed.conversations[0].id, conversationId);
        assert.equal((await store.find(base)).conversation.id, conversationId);
        await assert.rejects(store.get({ actor: { ...actor, sub: actor.sub + 1 }, contextKey, conversationId }), { code: 'AI_CHAT_NOT_FOUND' });
        await assert.rejects(store.get({ actor, contextKey: 'd'.repeat(64), conversationId }), { code: 'AI_CHAT_NOT_FOUND' });
        const second = await store.save({ ...base, conversationId, requestId: randomUUID(), expectedMessageCount: 2, userMessage: 'Follow-up verification' });
        assert.equal(second.messages.length, 4);
        assert.equal(second.conversation.expiresAt, first.conversation.expiresAt);
        await assert.rejects(store.save({ ...base, conversationId, requestId: randomUUID(), expectedMessageCount: 2 }), { code: 'AI_CONVERSATION_CHANGED' });

        await client.query('SAVEPOINT retention_constraint');
        await assert.rejects(client.query("UPDATE integrations.ai_conversations SET expires_at=expires_at+INTERVAL '1 hour' WHERE id=$1", [conversationId]), { code: '23514' });
        await client.query('ROLLBACK TO SAVEPOINT retention_constraint');
        await client.query('RELEASE SAVEPOINT retention_constraint');
        await client.query("UPDATE integrations.ai_conversations SET created_at=statement_timestamp()-INTERVAL '192 hours', expires_at=statement_timestamp()-INTERVAL '24 hours' WHERE id=$1", [conversationId]);
        await assert.rejects(store.get({ actor, contextKey, conversationId }), { code: 'AI_CHAT_NOT_FOUND' });
        // Listing removes this synthetic owner's expired conversation and cascades its messages.
        assert.equal((await store.list({ actor, contextKey })).conversations.length, 0);
        const children = await client.query('SELECT COUNT(*)::int AS total FROM integrations.ai_messages WHERE conversation_id=$1', [conversationId]);
        assert.equal(children.rows[0].total, 0);
        const next = await store.save({ ...base, requestId: randomUUID() });
        await store.remove({ actor, contextKey, conversationId: next.conversation.id });
        assert.equal((await store.list({ actor, contextKey })).conversations.length, 0);
    } finally {
        await client.query('ROLLBACK');
        client.release();
        await pool.end();
    }
});
