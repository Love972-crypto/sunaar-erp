import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middleware/auth.middleware.js';
import { requireAiActor } from '../middleware/aiActor.middleware.js';
import { aiAssistant } from '../services/aiAssistant.service.js';
import { aiError, getAiProviderStatus } from '../services/gemini.service.js';

const pagesModule = () => import('../config/aiPages.js');
const settingsModule = () => import('../services/aiModelSettings.service.js');
const contextModule = () => import('../services/aiContext.service.js');
const storageModule = () => import('../services/aiConversationStore.service.js');
const ownerKey = (req) => `${req.aiActor.account_type}:${req.aiActor.sub}`;
const boundedInteger = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
};
const rejectRate = (req, res) => {
    const seconds = Math.max(1, Math.ceil(((req.rateLimit?.resetTime?.getTime() || Date.now() + 60000) - Date.now()) / 1000));
    res.setHeader('Retry-After', String(seconds));
    res.status(429).json({ code: 'AI_RATE_LIMITED', message: 'Please wait before asking the assistant again.', retry_after_seconds: seconds });
};

export const parseAiHistoryContext = (query = {}) => {
    let filters = {};
    if (query.filters != null) {
        if (typeof query.filters !== 'string' || query.filters.length > 4096) throw aiError(422, 'AI_INVALID_CONTEXT', 'The page filters are invalid.');
        try { filters = JSON.parse(query.filters); }
        catch { throw aiError(422, 'AI_INVALID_CONTEXT', 'The page filters are invalid.'); }
    }
    return { pageKey: query.pageKey, filters };
};

const sendError = (res, error) => {
    if (res.headersSent || res.destroyed) return;
    const expected = error?.expose === true && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
    res.status(expected ? error.status : 503).json({
        code: expected ? error.code : 'AI_UNAVAILABLE',
        message: expected ? error.message : 'The assistant is unavailable. Try again shortly.',
    });
};

export const createAiRouter = ({
    auth = requireAuth, actor = requireAiActor, assistant = aiAssistant,
    normalizeContext = async (input) => (await contextModule()).resolveAiPageContext(input),
    listPages = async (user) => (await pagesModule()).listAiPages(user),
    getStorage = storageModule, providerStatus = getAiProviderStatus,
    getSettings = async () => (await settingsModule()).aiModelSettings,
} = {}) => {
    const router = Router();
    router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store, private'); next(); });
    router.use(auth, actor);

    /* A provider outage, timeout or misconfiguration must not spend the user's
       question budget: otherwise a few failed attempts lock them out for ten
       minutes without ever producing an answer. Server failures (5xx) are not
       counted; successful answers and client errors still are, so the budget
       remains a real cost guard. Keyed by account, never by IP — a showroom
       puts 14-20 staff behind one NAT'd address. */
    const chatLimiter = rateLimit({
        windowMs: 10 * 60000, max: 30, keyGenerator: ownerKey,
        skipFailedRequests: true,
        requestWasSuccessful: (_req, res) => res.statusCode < 500,
        standardHeaders: true, legacyHeaders: false, handler: rejectRate,
    });
    const historyLimiter = rateLimit({
        windowMs: 60000, max: 60, keyGenerator: ownerKey,
        standardHeaders: true, legacyHeaders: false, handler: rejectRate,
    });

    /* Model administration is a super-admin action and is authorised from the
       freshly reloaded actor, never from the browser-supplied token role. */
    const requireModelAdmin = (req) => {
        if (req.aiActor?.role !== 'super_admin') {
            throw aiError(403, 'AI_FORBIDDEN', 'Only a Super Admin can change the assistant model.');
        }
    };

    router.get('/status', async (req, res) => {
        try {
            const settings = await getSettings();
            const model = await settings.getSelectedModel();
            res.json({
                ...providerStatus(process.env, model), retentionDays: 7,
                pages: await listPages(req.aiActor),
                // Only a Super Admin sees which model is active or may change it.
                ...(req.aiActor?.role === 'super_admin'
                    ? { model, modelSource: settings.selectedSource(), canManageModel: true }
                    : {}),
            });
        } catch (error) { sendError(res, error); }
    });

    router.get('/models', historyLimiter, async (req, res) => {
        try {
            requireModelAdmin(req);
            const settings = await getSettings();
            const refresh = String(req.query.refresh || '') === '1';
            const [models, selected] = await Promise.all([
                settings.listModels({ refresh }), settings.getSelectedModel(),
            ]);
            res.json({ models, selected: selected || null, source: settings.selectedSource() });
        } catch (error) { sendError(res, error); }
    });

    router.put('/model', historyLimiter, async (req, res) => {
        try {
            requireModelAdmin(req);
            const body = req.body;
            if (!body || typeof body !== 'object' || Array.isArray(body)
                || Object.keys(body).some((key) => key !== 'model')) {
                throw aiError(422, 'AI_INVALID_REQUEST', 'The model request is invalid.');
            }
            const settings = await getSettings();
            const model = await settings.setSelectedModel({ model: body.model, actor: req.aiActor });
            res.json({ model, source: 'database', ...providerStatus(process.env, model) });
        } catch (error) { sendError(res, error); }
    });

    router.post('/chat', chatLimiter, async (req, res) => {
        const controller = new AbortController();
        const close = () => { if (!res.writableEnded) controller.abort(); };
        res.on('close', close);
        // The provider call has its own timeout, but context building, storage
        // and validation did not. Without an overall deadline a stalled step
        // holds the per-conversation lock and the caller waits indefinitely.
        const budget = boundedInteger(process.env.AI_TIMEOUT_MS, 25000, 1000, 45000) + 20000;
        const deadline = setTimeout(() => controller.abort(), budget);
        try {
            const result = await assistant.chat({ actor: req.aiActor, body: req.body, signal: controller.signal });
            if (!res.destroyed) res.json(result);
        } catch (error) { sendError(res, error); }
        finally { clearTimeout(deadline); res.removeListener('close', close); }
    });

    const historyOwner = async (req) => {
        const { contextKey } = await normalizeContext({ actor: req.aiActor, ...parseAiHistoryContext(req.query) });
        if (req.params.id != null && !/^[a-zA-Z0-9_-]{1,80}$/.test(req.params.id)) {
            throw aiError(422, 'AI_INVALID_REQUEST', 'Conversation is invalid.');
        }
        return { actor: req.aiActor, contextKey, conversationId: req.params.id };
    };

    router.get('/conversations', historyLimiter, async (req, res) => {
        try {
            const owner = await historyOwner(req);
            const page = Number(req.query.page ?? 1);
            if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw aiError(422, 'AI_INVALID_REQUEST', 'Page is invalid.');
            res.json(await (await getStorage()).listAiConversations({ ...owner, page }));
        } catch (error) { sendError(res, error); }
    });

    router.get('/conversations/:id', historyLimiter, async (req, res) => {
        try {
            const result = await (await getStorage()).getAiConversation(await historyOwner(req));
            if (!result) throw aiError(404, 'AI_CONVERSATION_NOT_FOUND', 'This conversation is unavailable or has expired.');
            res.json(result);
        } catch (error) { sendError(res, error); }
    });

    router.delete('/conversations/:id', historyLimiter, async (req, res) => {
        try {
            await (await getStorage()).deleteAiConversation(await historyOwner(req));
            res.status(204).end();
        } catch (error) { sendError(res, error); }
    });

    return router;
};

export default createAiRouter();
