import { randomUUID } from 'node:crypto';
import { pool } from '../config/db.js';

export const AI_RETENTION_DAYS = 7;
export const AI_MAX_MESSAGES = 40;
const PAGE_SIZE = 15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INTERNAL_ROLES = new Set(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user']);
const fail = (status, code, message) => Object.assign(new Error(message), { status, code, expose: true });

const ownerOf = (actor) => {
    const id = Number(actor?.sub ?? actor?.id);
    if (!['admin', 'employee'].includes(actor?.account_type) || !INTERNAL_ROLES.has(actor?.role)
        || !Number.isSafeInteger(id) || id < 1 || actor?.is_active === false) {
        throw fail(403, 'AI_ACCESS_DENIED', 'Your account cannot access this conversation.');
    }
    return [actor.account_type, id];
};

const requireId = (value) => {
    if (!UUID.test(String(value || ''))) throw fail(422, 'AI_INVALID_ID', 'Choose a valid conversation.');
    return value;
};
const requireContext = (value) => {
    if (!/^[a-f0-9]{64}$/i.test(String(value || ''))) throw fail(422, 'AI_INVALID_CONTEXT', 'Reload this page and try again.');
    return value;
};
const iso = (value) => new Date(value).toISOString();
const serializeConversation = (row) => ({
    id: row.id, pageKey: row.page_key, title: row.title,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), expiresAt: iso(row.expires_at),
});
const serializeMessage = (row) => ({
    id: row.id, role: row.role, content: row.content, createdAt: iso(row.created_at),
    ...(row.role === 'assistant' ? {
        answer: row.answer, evidence: row.evidence || [], calculations: row.calculations || [], limitations: row.limitations || [],
    } : {}),
});
const safeJson = (value, max = 160_000) => {
    const text = JSON.stringify(value);
    if (!text || Buffer.byteLength(text, 'utf8') > max) {
        throw fail(422, 'AI_CONTEXT_TOO_LARGE', 'Narrow the question to one showroom or record.');
    }
    return text;
};

/** No runtime schema creation. Install the explicitly approved AI migration first. */
export const createAiConversationStore = (db = pool) => {
    const read = async (client, { actor, contextKey, conversationId }) => {
        const [type, accountId] = ownerOf(actor);
        requireId(conversationId);
        requireContext(contextKey);
        const { rows } = await client.query(
            `SELECT * FROM integrations.ai_conversations
              WHERE id=$1 AND account_type=$2 AND account_id=$3 AND context_key=$4
                AND expires_at > clock_timestamp()`,
            [conversationId, type, accountId, contextKey],
        );
        if (!rows[0]) throw fail(404, 'AI_CHAT_NOT_FOUND', 'This chat has expired or is not available on this page.');
        const messages = await client.query(
            `SELECT m.* FROM integrations.ai_messages m
               JOIN integrations.ai_conversations c ON c.id=m.conversation_id
              WHERE c.id=$1 AND c.account_type=$2 AND c.account_id=$3 AND c.context_key=$4
                AND c.expires_at > clock_timestamp()
              ORDER BY m.sequence_no LIMIT $5`,
            [conversationId, type, accountId, contextKey, AI_MAX_MESSAGES],
        );
        return { conversation: serializeConversation(rows[0]), messages: messages.rows.map(serializeMessage) };
    };

    const findExchange = async (client, args) => {
        const { actor, contextKey, conversationId, requestId, userMessage } = args;
        const [type, accountId] = ownerOf(actor);
        requireId(requestId);
        requireContext(contextKey);
        if (conversationId) requireId(conversationId);
        const { rows } = await client.query(
            `SELECT c.id, c.context_key, m.content FROM integrations.ai_conversations c
               JOIN integrations.ai_messages m ON m.conversation_id=c.id
              WHERE c.account_type=$1 AND c.account_id=$2 AND m.request_id=$3
                AND m.role='user' AND c.expires_at > clock_timestamp() LIMIT 1`,
            [type, accountId, requestId],
        );
        if (!rows[0]) return null;
        if (rows[0].context_key !== contextKey || (conversationId && rows[0].id !== conversationId)
            || (userMessage != null && rows[0].content !== userMessage)) {
            throw fail(409, 'AI_REQUEST_CONFLICT', 'Start a new request for this question.');
        }
        return read(client, { actor, contextKey, conversationId: rows[0].id });
    };

    const purgeExpired = async () => {
        const result = await db.query('DELETE FROM integrations.ai_conversations WHERE expires_at <= clock_timestamp()');
        return { deleted: result.rowCount || 0 };
    };

    const list = async ({ actor, contextKey, page = 1 }) => {
        const [type, accountId] = ownerOf(actor);
        requireContext(contextKey);
        const requestedPage = Number(page);
        if (!Number.isSafeInteger(requestedPage) || requestedPage < 1 || requestedPage > 10000) {
            throw fail(422, 'AI_INVALID_PAGE', 'Choose a valid history page.');
        }
        await db.query(
            `DELETE FROM integrations.ai_conversations
              WHERE account_type=$1 AND account_id=$2 AND expires_at <= clock_timestamp()`, [type, accountId],
        );
        const count = await db.query(
            `SELECT COUNT(*)::int AS total FROM integrations.ai_conversations
              WHERE account_type=$1 AND account_id=$2 AND context_key=$3 AND expires_at > clock_timestamp()`,
            [type, accountId, contextKey],
        );
        const total = Number(count.rows[0]?.total || 0);
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const activePage = Math.min(requestedPage, pages);
        const { rows } = await db.query(
            `SELECT * FROM integrations.ai_conversations
              WHERE account_type=$1 AND account_id=$2 AND context_key=$3 AND expires_at > clock_timestamp()
              ORDER BY updated_at DESC, id DESC LIMIT $4 OFFSET $5`,
            [type, accountId, contextKey, PAGE_SIZE, (activePage - 1) * PAGE_SIZE],
        );
        return { conversations: rows.map(serializeConversation), pagination: { page: activePage, perPage: PAGE_SIZE, total, pages } };
    };

    const save = async (args) => {
        const { actor, contextKey, pageKey, requestId, userMessage, answer, evidence = [], calculations = [], limitations = [] } = args;
        const [type, accountId] = ownerOf(actor);
        requireContext(contextKey);
        requireId(requestId);
        if (args.conversationId) requireId(args.conversationId);
        if (!Number.isInteger(args.expectedMessageCount) || args.expectedMessageCount < 0
            || args.expectedMessageCount > AI_MAX_MESSAGES || args.expectedMessageCount % 2 !== 0) {
            throw fail(422, 'AI_INVALID_CONTEXT', 'Reload this conversation and try again.');
        }
        if (typeof pageKey !== 'string' || !/^[a-z][a-z0-9_.-]{1,79}$/.test(pageKey)) {
            throw fail(422, 'AI_INVALID_PAGE', 'This page is not available for chat.');
        }
        if (typeof userMessage !== 'string' || !userMessage.trim() || userMessage.length > 2000) {
            throw fail(422, 'AI_INVALID_MESSAGE', 'Write a question of up to 2,000 characters.');
        }
        if (!answer || typeof answer.summary !== 'string' || !answer.summary.trim()) {
            throw fail(502, 'AI_INVALID_RESPONSE', 'The answer could not be verified. Try again.');
        }
        const answerJson = safeJson(answer, 32000);
        const evidenceJson = safeJson(evidence);
        const calculationsJson = safeJson(calculations, 80000);
        const limitationsJson = safeJson(limitations, 12000);
        const content = [answer.summary, ...(answer.steps || []), answer.encouragement].filter(Boolean).join('\n\n');
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            // Serializes saves/deletes for this owner across API processes. No content in the lock key.
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sunaar-ai:${type}:${accountId}`]);
            const duplicate = await findExchange(client, args);
            if (duplicate) { await client.query('COMMIT'); return duplicate; }
            await client.query(
                `DELETE FROM integrations.ai_conversations
                  WHERE account_type=$1 AND account_id=$2 AND expires_at <= clock_timestamp()`, [type, accountId],
            );
            let conversationId = args.conversationId;
            if (conversationId) {
                const existing = await client.query(
                    `SELECT id FROM integrations.ai_conversations
                      WHERE id=$1 AND account_type=$2 AND account_id=$3 AND context_key=$4
                        AND page_key=$5 AND expires_at > clock_timestamp() FOR UPDATE`,
                    [conversationId, type, accountId, contextKey, pageKey],
                );
                if (!existing.rows[0]) throw fail(404, 'AI_CHAT_NOT_FOUND', 'This chat has expired or is not available on this page.');
            } else {
                const count = await client.query(
                    `SELECT COUNT(*)::int AS total FROM integrations.ai_conversations
                      WHERE account_type=$1 AND account_id=$2 AND expires_at > clock_timestamp()`, [type, accountId],
                );
                if (Number(count.rows[0]?.total || 0) >= 100) throw fail(429, 'AI_CHAT_LIMIT', 'Delete an earlier chat before starting another.');
                conversationId = randomUUID();
                await client.query(
                    `INSERT INTO integrations.ai_conversations
                        (id, account_type, account_id, context_key, page_key, title, initial_request_id, created_at, updated_at, expires_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,statement_timestamp(),statement_timestamp(),statement_timestamp()+INTERVAL '168 hours')`,
                    [conversationId, type, accountId, contextKey, pageKey, userMessage.trim().replace(/\s+/g, ' ').slice(0, 100), requestId],
                );
            }
            const count = await client.query(
                'SELECT COUNT(*)::int AS total FROM integrations.ai_messages WHERE conversation_id=$1', [conversationId],
            );
            const messageCount = Number(count.rows[0]?.total || 0);
            if (messageCount !== args.expectedMessageCount) {
                throw fail(409, 'AI_CONVERSATION_CHANGED', 'Another answer was added to this chat. Reopen it and send your question again.');
            }
            if (messageCount + 2 > AI_MAX_MESSAGES) throw fail(409, 'AI_CONVERSATION_FULL', 'This chat is full. Start a new chat to continue.');
            await client.query(
                `INSERT INTO integrations.ai_messages
                    (id,conversation_id,request_id,sequence_no,role,content,answer,evidence,calculations,limitations)
                 VALUES ($1,$3,$4,$5,'user',$7,NULL,'[]','[]','[]'),
                        ($2,$3,$4,$6,'assistant',$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb)`,
                [randomUUID(), randomUUID(), conversationId, requestId, messageCount + 1, messageCount + 2,
                    userMessage, content, answerJson, evidenceJson, calculationsJson, limitationsJson],
            );
            // Expiry is intentionally immutable: another message does not extend the seven-day clock.
            await client.query('UPDATE integrations.ai_conversations SET updated_at=clock_timestamp() WHERE id=$1', [conversationId]);
            const result = await read(client, { actor, contextKey, conversationId });
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally { client.release(); }
    };

    const remove = async ({ actor, contextKey, conversationId }) => {
        const [type, accountId] = ownerOf(actor);
        requireContext(contextKey);
        requireId(conversationId);
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sunaar-ai:${type}:${accountId}`]);
            const result = await client.query(
                `DELETE FROM integrations.ai_conversations
                  WHERE id=$1 AND account_type=$2 AND account_id=$3 AND context_key=$4 RETURNING id`,
                [conversationId, type, accountId, contextKey],
            );
            if (!result.rowCount) throw fail(404, 'AI_CHAT_NOT_FOUND', 'This chat has expired or is not available on this page.');
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally { client.release(); }
    };
    return { list, get: (args) => read(db, args), save, remove, find: (args) => findExchange(db, args), purgeExpired };
};

const store = createAiConversationStore();
export const listAiConversations = store.list;
export const getAiConversation = store.get;
export const saveAiExchange = store.save;
export const deleteAiConversation = store.remove;
export const findAiExchange = store.find;
export const purgeExpiredAiConversations = store.purgeExpired;
