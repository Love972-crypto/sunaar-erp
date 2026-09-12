import { createHash } from 'node:crypto';
import { aiError, assertAiConfigured, createGeminiClient, geminiClient } from './gemini.service.js';
import { assertAiIdentity } from '../middleware/aiActor.middleware.js';

const identifier = (value, label, required = false) => {
    if (value == null && !required) return undefined;
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) {
        throw aiError(422, 'AI_INVALID_REQUEST', `${label} is invalid.`);
    }
    return value;
};

export const validateAiChatInput = (body) => {
    const allowed = new Set(['pageKey', 'filters', 'contextRevision', 'message', 'conversationId', 'requestId']);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !allowed.has(key))) {
        throw aiError(422, 'AI_INVALID_REQUEST', 'The assistant request is invalid.');
    }
    if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 2000
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(body.message)) {
        throw aiError(422, 'AI_INVALID_MESSAGE', 'Enter a question of up to 2,000 characters.');
    }
    if (typeof body.contextRevision !== 'string' || !body.contextRevision || body.contextRevision.length > 180) {
        throw aiError(422, 'AI_INVALID_CONTEXT', 'Refresh the page context and try again.');
    }
    return {
        pageKey: body.pageKey, filters: body.filters || {}, contextRevision: body.contextRevision,
        message: body.message.trim(), conversationId: identifier(body.conversationId, 'Conversation'),
        requestId: identifier(body.requestId, 'Request', true),
    };
};

const contextModule = () => import('./aiContext.service.js');
const storageModule = () => import('./aiConversationStore.service.js');
const settingsModule = () => import('./aiModelSettings.service.js');

/* The operator-selected model wins over the deployment default so a new model
   can be adopted from the UI. Settings failures fall back to the environment
   rather than taking the assistant offline. */
const selectedModel = async (env) => {
    try { return (await settingsModule()).aiModelSettings.getSelectedModel(); }
    catch { return env.GEMINI_MODEL; }
};

export const createAiAssistant = ({
    normalizeContext = async (input) => (await contextModule()).resolveAiPageContext(input),
    buildContext = async (input) => (await contextModule()).buildAiContext(input),
    storage = null, provider = geminiClient, env = process.env,
    // A caller-supplied env (tests, alternate deployments) is authoritative.
    // Only the real process environment consults the operator-selected store.
    resolveModel = env === process.env ? () => selectedModel(env) : () => env.GEMINI_MODEL,
} = {}) => {
    const pendingRequests = new Map();
    const busyConversations = new Set();
    const getStorage = async () => storage || storageModule();

    const chat = async ({ actor, body, signal }) => {
        assertAiIdentity(actor);
        const input = validateAiChatInput(body);
        assertAiConfigured(env, await resolveModel());
        // Includes current team membership where historical RSO evidence is scoped.
        const normalized = await normalizeContext({ actor, pageKey: input.pageKey, filters: input.filters });
        const actorKey = `${actor.account_type}:${actor.sub}`;
        const requestKey = `${actorKey}:${input.requestId}`;
        const fingerprint = createHash('sha256').update(JSON.stringify([
            normalized.contextKey, input.conversationId || null, input.message,
        ])).digest('hex');
        const pending = pendingRequests.get(requestKey);
        if (pending) {
            if (pending.fingerprint !== fingerprint) throw aiError(409, 'AI_REQUEST_CONFLICT', 'This request changed. Send your question again.');
            return { ...(await pending.promise), contextRevision: input.contextRevision };
        }
        const conversationKey = `${actorKey}:${input.conversationId || normalized.contextKey}`;
        if (busyConversations.has(conversationKey)) throw aiError(409, 'AI_CONVERSATION_BUSY', 'Wait for the current answer before sending another question.');
        if (pendingRequests.size >= 50) throw aiError(429, 'AI_BUSY', 'The assistant is busy. Try again shortly.');
        busyConversations.add(conversationKey);
        const promise = (async () => {
            const store = await getStorage();
            const owner = { actor, contextKey: normalized.contextKey, conversationId: input.conversationId };
            const replay = await store.findAiExchange({ ...owner, requestId: input.requestId, userMessage: input.message });
            if (replay) return replay;
            assertAiConfigured(env, await resolveModel());
            const previous = input.conversationId ? await store.getAiConversation(owner) : null;
            if (input.conversationId && !previous) throw aiError(404, 'AI_CONVERSATION_NOT_FOUND', 'This conversation is unavailable or has expired. Start a new conversation.');
            if ((previous?.messages?.length || 0) >= (store.AI_MAX_MESSAGES || 40)) {
                throw aiError(409, 'AI_CONVERSATION_FULL', 'This chat is full. Start a new chat to continue.');
            }
            if (signal?.aborted) throw aiError(499, 'AI_CANCELLED', 'The assistant request was cancelled.');
            const context = await buildContext({ actor, pageKey: input.pageKey, filters: normalized.filters });
            if (context.contextKey !== normalized.contextKey) throw aiError(409, 'AI_CONTEXT_CHANGED', 'The page context changed. Try again.');
            const { answer } = await provider.generateAnswer({ context, message: input.message, history: previous?.messages || [], signal });
            if (signal?.aborted) throw aiError(499, 'AI_CANCELLED', 'The assistant request was cancelled.');
            const latest = await normalizeContext({ actor, pageKey: input.pageKey, filters: normalized.filters });
            if (latest.contextKey !== normalized.contextKey) throw aiError(409, 'AI_CONTEXT_CHANGED', 'Your page access changed. Refresh the page and start a new chat.');
            // Retain the sources supporting this answer, not every permitted
            // report row. Full conversation text still supplies later memory.
            const calculationIds = new Set(answer.calculationIds || []);
            const calculations = (context.calculations || []).filter((entry) => calculationIds.has(entry.id));
            const evidenceIds = new Set(answer.evidenceIds || []);
            for (const calculation of calculations) if (calculation.evidenceId) evidenceIds.add(calculation.evidenceId);
            const evidence = (context.evidence || []).filter((entry) => evidenceIds.has(entry.id));
            return store.saveAiExchange({
                ...owner, pageKey: input.pageKey, requestId: input.requestId, userMessage: input.message,
                expectedMessageCount: previous?.messages?.length || 0,
                answer, evidence, calculations, limitations: context.limitations || [],
            });
        })();
        pendingRequests.set(requestKey, { fingerprint, promise });
        try { return { ...(await promise), contextRevision: input.contextRevision }; }
        finally {
            pendingRequests.delete(requestKey);
            busyConversations.delete(conversationKey);
        }
    };

    return { chat };
};

/* Production wiring: the provider resolves the operator-selected model too, so
   a model chosen in the UI takes effect without restarting the backend. */
export const aiAssistant = createAiAssistant({
    provider: createGeminiClient({ resolveModel: () => selectedModel(process.env) }),
});
