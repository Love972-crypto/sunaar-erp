/* The active Gemini model is an operator choice, not a redeploy. The catalogue
   is read live from the provider so newly released models appear on their own,
   and the selection is persisted in the approved integrations schema. The API
   key never leaves this process: the browser receives model ids only. */
import { aiError } from './gemini.service.js';

const CATALOGUE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const MODEL_NAME = /^gemini-[a-zA-Z0-9._-]{1,80}$/;
const CATALOGUE_TTL_MS = 10 * 60_000;
const SELECTION_TTL_MS = 30_000;

/* An ERP page assistant needs grounded JSON text. Image, speech, music, video,
   robotics, embedding and research-agent variants either cannot return the
   answer schema or carry tool behaviour this feature must never enable. */
const EXCLUDED = /(?:image|tts|audio|speech|music|video|vision|embedding|robotics|computer-use|omni|transcribe|deep-research|customtools|nano-banana|lyria|veo|imagen)/i;

const isSelectable = (model) => {
    const id = String(model?.name || '').replace(/^models\//, '');
    return MODEL_NAME.test(id)
        && Array.isArray(model.supportedGenerationMethods)
        && model.supportedGenerationMethods.includes('generateContent')
        && !EXCLUDED.test(id);
};

/* Newer generations first, then flash before pro so the cheaper, faster model
   leads the list; the provider returns no stable ordering of its own. */
const rank = (id) => {
    const generation = Number((id.match(/^gemini-(\d+(?:\.\d+)?)/) || [])[1]) || 0;
    const preview = /preview|exp|latest/.test(id) ? 1 : 0;
    const family = /flash-lite/.test(id) ? 1 : /flash/.test(id) ? 0 : 2;
    return [preview, -generation, family, id];
};

const compare = (a, b) => {
    const left = rank(a), right = rank(b);
    for (let i = 0; i < left.length; i++) {
        if (left[i] === right[i]) continue;
        return left[i] < right[i] ? -1 : 1;
    }
    return 0;
};

export const createAiModelSettings = ({
    env = process.env, fetchImpl = globalThis.fetch, query, now = () => Date.now(),
} = {}) => {
    let catalogue = null;
    let selection = null;

    const db = async (text, values) => {
        const run = query || (await import('../config/db.js')).pool.query.bind((await import('../config/db.js')).pool);
        return run(text, values);
    };

    /** Persisted choice wins, then the deployment environment. Cached briefly so
     * a chat request does not pay a settings round trip on every message. */
    const getSelectedModel = async () => {
        if (selection && now() - selection.at < SELECTION_TTL_MS) return selection.value;
        let stored = null;
        try {
            const { rows } = await db("SELECT value FROM integrations.ai_settings WHERE key='model'");
            const value = String(rows?.[0]?.value || '').trim();
            if (MODEL_NAME.test(value)) stored = value;
        } catch { /* Settings storage is optional; fall back to the environment. */ }
        const fallback = String(env.GEMINI_MODEL || '').trim();
        const value = stored || (MODEL_NAME.test(fallback) ? fallback : '');
        selection = { value, at: now(), source: stored ? 'database' : value ? 'environment' : null };
        return value;
    };

    const selectedSource = () => selection?.source ?? null;

    /** Live provider catalogue. A provider outage must not hide the model the
     * assistant is already running on, so the current selection is preserved. */
    const listModels = async ({ refresh = false } = {}) => {
        const key = String(env.GEMINI_API_KEY || '').trim();
        if (!key) throw aiError(503, 'AI_NOT_CONFIGURED', 'The assistant key is not configured yet. Contact your administrator.');
        if (!refresh && catalogue && now() - catalogue.at < CATALOGUE_TTL_MS) return catalogue.models;
        let response;
        try {
            response = await fetchImpl(CATALOGUE_URL, { headers: { 'x-goog-api-key': key } });
        } catch {
            throw aiError(503, 'AI_PROVIDER_UNAVAILABLE', 'The model list could not be loaded. Try again shortly.');
        }
        if (!response.ok) {
            await response.body?.cancel?.();
            if (response.status === 401 || response.status === 403) throw aiError(503, 'AI_NOT_CONFIGURED', 'The assistant key was rejected by the provider. Contact your administrator.');
            if (response.status === 429) throw aiError(429, 'AI_PROVIDER_RATE_LIMITED', 'The provider is busy. Try again shortly.');
            throw aiError(503, 'AI_PROVIDER_UNAVAILABLE', 'The model list could not be loaded. Try again shortly.');
        }
        let payload;
        try { payload = await response.json(); }
        catch { throw aiError(503, 'AI_PROVIDER_UNAVAILABLE', 'The model list could not be read. Try again shortly.'); }
        const models = (Array.isArray(payload?.models) ? payload.models : [])
            .filter(isSelectable)
            .map((model) => String(model.name).replace(/^models\//, ''))
            .filter((id, index, all) => all.indexOf(id) === index)
            .sort(compare);
        if (!models.length) throw aiError(503, 'AI_PROVIDER_UNAVAILABLE', 'The provider returned no usable model. Try again shortly.');
        catalogue = { models, at: now() };
        return models;
    };

    const setSelectedModel = async ({ model, actor }) => {
        const value = String(model ?? '').trim();
        if (!MODEL_NAME.test(value)) throw aiError(422, 'AI_MODEL_INVALID', 'Choose a model from the list.');
        // Never persist an arbitrary string: the id must still be offered by the
        // provider, which also keeps a retired model from silently breaking chat.
        const models = await listModels({ refresh: true });
        if (!models.includes(value)) throw aiError(422, 'AI_MODEL_INVALID', 'That model is no longer available. Choose one from the current list.');
        const by = `${actor?.account_type || 'unknown'}:${actor?.sub ?? actor?.id ?? '0'}`.slice(0, 80);
        await db(`INSERT INTO integrations.ai_settings (key, value, updated_by)
                  VALUES ('model', $1, $2)
                  ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,
                      updated_at=statement_timestamp(), updated_by=EXCLUDED.updated_by`, [value, by]);
        selection = { value, at: now(), source: 'database' };
        return value;
    };

    const invalidate = () => { catalogue = null; selection = null; };

    return { listModels, getSelectedModel, setSelectedModel, selectedSource, invalidate };
};

export const aiModelSettings = createAiModelSettings();
