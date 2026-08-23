/* Official Meta Graph client for the WhatsApp Business Cloud API.
 *
 * Security boundaries:
 *   - fixed HTTPS origin and API version (no caller-controlled URLs / SSRF)
 *   - bearer tokens stay in headers, never query strings or error messages
 *   - every call is time-bounded
 *   - Meta response bodies are reduced to safe error codes before crossing
 *     the service boundary
 */

export const META_GRAPH_ORIGIN = 'https://graph.facebook.com';
export const META_GRAPH_VERSION = 'v26.0';
export const META_REQUEST_TIMEOUT_MS = 12_000;

const idPart = (value, label) => {
    const id = String(value || '').trim();
    if (!/^\d{5,32}$/.test(id)) {
        throw Object.assign(new Error(`${label} is invalid.`), {
            status: 400,
            code: 'WHATSAPP_ID_INVALID',
        });
    }
    return encodeURIComponent(id);
};

const groupIdPart = (value) => {
    const id = String(value || '').trim();
    if (!id || id.length > 160 || !/^[a-zA-Z0-9@._:-]+$/.test(id)) {
        throw Object.assign(new Error('WhatsApp Group ID is invalid.'), {
            status: 400,
            code: 'WHATSAPP_GROUP_ID_INVALID',
        });
    }
    return encodeURIComponent(id);
};

const safeMetaFailure = (httpStatus, payload) => {
    const metaCode = Number(payload?.error?.code) || null;
    const metaSubcode = Number(payload?.error?.error_subcode) || null;
    let message = 'Meta rejected the request. Check the connection details and account eligibility.';
    let code = 'META_REQUEST_REJECTED';
    let status = 502;

    if (metaCode === 190 || httpStatus === 401) {
        message = 'Meta access token is invalid or expired. Rotate the token and validate again.';
        code = 'META_TOKEN_REJECTED';
        status = 422;
    } else if ([10, 200, 294].includes(metaCode) || httpStatus === 403) {
        message = 'Meta denied this operation. Check WhatsApp permissions and business access.';
        code = 'META_PERMISSION_DENIED';
        status = 422;
    } else if ([4, 17, 32, 613].includes(metaCode) || httpStatus === 429) {
        message = 'Meta rate-limited this operation. Try again later.';
        code = 'META_RATE_LIMITED';
        status = 429;
    } else if (metaCode === 100 || httpStatus === 400) {
        message = 'Meta could not validate one of the supplied IDs or this account is not eligible for the requested API.';
        code = 'META_CONFIGURATION_REJECTED';
        status = 422;
    }

    return Object.assign(new Error(message), {
        status,
        code,
        metaCode,
        metaSubcode,
    });
};

const parseResponse = async (response) => {
    const text = await response.text();
    let payload = {};
    try { payload = text ? JSON.parse(text) : {}; } catch { payload = {}; }
    if (!response.ok) throw safeMetaFailure(response.status, payload);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw Object.assign(new Error('Meta returned an unexpected response.'), {
            status: 502,
            code: 'META_RESPONSE_INVALID',
        });
    }
    return payload;
};

export const createWhatsAppMetaClient = ({
    fetchImpl = globalThis.fetch,
    timeoutMs = META_REQUEST_TIMEOUT_MS,
} = {}) => {
    if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');

    const request = async ({ path, accessToken, appSecretProof, method = 'GET', query, body }) => {
        if (!String(accessToken || '').trim()) {
            throw Object.assign(new Error('WhatsApp access token is not configured.'), {
                status: 409,
                code: 'WHATSAPP_TOKEN_MISSING',
            });
        }

        const url = new URL(`${META_GRAPH_ORIGIN}/${META_GRAPH_VERSION}/${path}`);
        Object.entries(query || {}).forEach(([key, value]) => {
            if (value !== null && value !== undefined && value !== '') url.searchParams.set(key, String(value));
        });
        if (appSecretProof) url.searchParams.set('appsecret_proof', String(appSecretProof));

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetchImpl(url, {
                method,
                headers: {
                    Accept: 'application/json',
                    Authorization: `Bearer ${String(accessToken).trim()}`,
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: controller.signal,
            });
            return await parseResponse(response);
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw Object.assign(new Error('Meta did not respond in time. Try again.'), {
                    status: 504,
                    code: 'META_REQUEST_TIMEOUT',
                });
            }
            if (error?.code && String(error.code).startsWith('META_')) throw error;
            if (error?.code?.startsWith?.('WHATSAPP_')) throw error;
            throw Object.assign(new Error('Meta is temporarily unreachable. Try again.'), {
                status: 502,
                code: 'META_NETWORK_ERROR',
            });
        } finally {
            clearTimeout(timer);
        }
    };

    return {
        getApp: ({ metaAppId, accessToken, appSecretProof }) => request({
            path: idPart(metaAppId, 'Meta App ID'),
            accessToken,
            appSecretProof,
            query: { fields: 'id,name' },
        }),

        getPhoneNumber: ({ phoneNumberId, accessToken, appSecretProof }) => request({
            path: idPart(phoneNumberId, 'Phone Number ID'),
            accessToken,
            appSecretProof,
            query: {
                fields: 'id,display_phone_number,verified_name,quality_rating,code_verification_status,platform_type',
            },
        }),

        listWabaPhoneNumbers: ({ wabaId, accessToken, appSecretProof, after }) => request({
            path: `${idPart(wabaId, 'WABA ID')}/phone_numbers`,
            accessToken,
            appSecretProof,
            query: {
                fields: 'id,display_phone_number,verified_name',
                limit: 100,
                after,
            },
        }),

        subscribeApp: ({ wabaId, accessToken, appSecretProof }) => request({
            path: `${idPart(wabaId, 'WABA ID')}/subscribed_apps`,
            accessToken,
            appSecretProof,
            method: 'POST',
        }),

        listGroups: ({ phoneNumberId, accessToken, appSecretProof, after, limit = 50 }) => request({
            path: `${idPart(phoneNumberId, 'Phone Number ID')}/groups`,
            accessToken,
            appSecretProof,
            query: {
                fields: 'id,subject,creation_timestamp,total_participant_count',
                limit: Math.min(Math.max(Number(limit) || 50, 1), 50),
                after,
            },
        }),

        getGroup: ({ groupId, accessToken, appSecretProof }) => request({
            path: groupIdPart(groupId),
            accessToken,
            appSecretProof,
            query: {
                fields: 'id,subject,creation_timestamp,total_participant_count,participants',
            },
        }),
    };
};

export const whatsappMetaClient = createWhatsAppMetaClient();
