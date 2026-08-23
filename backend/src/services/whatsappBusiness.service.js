import net from 'node:net';

import { pool } from '../config/db.js';
import {
    createAppSecretProof,
    decryptWhatsAppSecret,
    encryptWhatsAppSecret,
    maskSecretHint,
    secretLastFour,
    timingSafeTextEqual,
    verifyMetaSignature,
} from '../utils/whatsappCredentialVault.js';
import {
    META_GRAPH_VERSION,
    whatsappMetaClient,
} from './whatsappMetaClient.service.js';

export const WHATSAPP_WEBHOOK_PATH = '/api/integrations/whatsapp/webhook';
export const WHATSAPP_GROUP_PAGE_SIZE = 15;
export const WHATSAPP_GROUP_CACHE_TTL_MS = 15 * 60 * 1000;
export const WHATSAPP_GROUP_SYNC_LIMIT = 50;
const WHATSAPP_CALLBACK_URL_MAX_LENGTH = 2048;

const SECRET_PURPOSE = {
    appSecret: 'app-secret',
    accessToken: 'access-token',
    verifyToken: 'verify-token',
};

const fail = (status, message, code, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

const assertAdminActor = (actor) => {
    if (!actor || !['super_admin', 'admin'].includes(actor.role)) {
        throw fail(403, 'Only a Super Admin or Admin can manage WhatsApp Business.', 'WHATSAPP_ADMIN_REQUIRED');
    }
};

const cleanId = (value, label, { optional = false } = {}) => {
    const id = String(value || '').trim();
    if (!id && optional) return null;
    if (!/^\d{5,32}$/.test(id)) throw fail(400, `${label} must contain digits only.`, 'WHATSAPP_ID_INVALID');
    return id;
};

const cleanSecret = (value, label, maxLength, minLength = 1) => {
    const secret = String(value || '').trim();
    if (!secret) return null;
    if (secret.length < minLength) throw fail(400, `${label} must be at least ${minLength} characters.`, 'WHATSAPP_SECRET_INVALID');
    if (secret.length > maxLength) throw fail(400, `${label} is too long.`, 'WHATSAPP_SECRET_INVALID');
    return secret;
};

const safeActor = (actor = {}) => ({
    accountType: String(actor.account_type || 'admin').slice(0, 32),
    accountId: Number.isInteger(Number(actor.id ?? actor.sub)) ? Number(actor.id ?? actor.sub) : null,
    name: String(actor.full_name || actor.email || 'Admin').slice(0, 160),
});

const safeRequestMeta = (meta = {}) => {
    const rawIp = String(meta.ip || '').split(',')[0].trim().replace(/^::ffff:/, '');
    return {
        ip: net.isIP(rawIp) ? rawIp : null,
        userAgent: String(meta.userAgent || '').slice(0, 500) || null,
    };
};

const auditEvent = async (db, {
    connectionId,
    eventType,
    actor,
    requestMeta,
    details = {},
}) => {
    const who = safeActor(actor);
    const request = safeRequestMeta(requestMeta);
    await db.query(
        `INSERT INTO audit.whatsapp_connection_events
             (connection_id, event_type, actor_account_type, actor_account_id,
              actor_name, ip, user_agent, details)
         VALUES ($1,$2,$3,$4,$5,$6::inet,$7,$8::jsonb)`,
        [
            connectionId || null,
            eventType,
            who.accountType,
            who.accountId,
            who.name,
            request.ip,
            request.userAgent,
            JSON.stringify(details || {}),
        ],
    );
};

export const normalizeWhatsAppCallbackUrl = (value, { allowOriginOnly = false } = {}) => {
    const configured = String(value || '').trim();
    if (!configured) return null;
    if (configured.length > WHATSAPP_CALLBACK_URL_MAX_LENGTH) {
        throw fail(400, 'Public Webhook Callback URL is too long.', 'WHATSAPP_CALLBACK_URL_INVALID');
    }
    try {
        const callback = new URL(configured);
        const localHttp = callback.protocol === 'http:'
            && ['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname);
        if (callback.protocol !== 'https:' && !localHttp) {
            throw fail(400, 'Public Webhook Callback URL must use HTTPS.', 'WHATSAPP_CALLBACK_URL_INVALID');
        }
        if (callback.username || callback.password || callback.search || callback.hash) {
            throw fail(400, 'Public Webhook Callback URL cannot include credentials, a query, or a fragment.', 'WHATSAPP_CALLBACK_URL_INVALID');
        }
        const path = callback.pathname.replace(/\/+$/, '') || '/';
        if (path === '/' && allowOriginOnly) callback.pathname = WHATSAPP_WEBHOOK_PATH;
        else if (path !== WHATSAPP_WEBHOOK_PATH) {
            throw fail(
                400,
                `Public Webhook Callback URL must end with ${WHATSAPP_WEBHOOK_PATH}.`,
                'WHATSAPP_CALLBACK_URL_INVALID',
            );
        } else callback.pathname = WHATSAPP_WEBHOOK_PATH;
        return callback.toString().replace(/\/$/, '');
    } catch (error) {
        if (error?.code === 'WHATSAPP_CALLBACK_URL_INVALID') throw error;
        throw fail(400, 'Enter a valid Public Webhook Callback URL.', 'WHATSAPP_CALLBACK_URL_INVALID');
    }
};

const environmentCallbackUrl = () => {
    try {
        return normalizeWhatsAppCallbackUrl(process.env.WHATSAPP_PUBLIC_BASE_URL, { allowOriginOnly: true });
    } catch {
        return null;
    }
};

const resolveCallbackUrl = (row) => {
    if (row?.webhook_callback_url) {
        try {
            return { url: normalizeWhatsAppCallbackUrl(row.webhook_callback_url), source: 'admin' };
        } catch {
            /* Invalid manual database edits must not be reported as the active
               admin URL. Fall through to the validated deployment fallback. */
        }
    }
    const environmentUrl = environmentCallbackUrl();
    return { url: environmentUrl, source: environmentUrl ? 'environment' : null };
};

const getConnectionRow = async (db = pool, { enabledOnly = false } = {}) => {
    const { rows } = await db.query(
        `SELECT *
           FROM integrations.whatsapp_connections
          WHERE singleton_key = TRUE
            ${enabledOnly ? 'AND is_enabled = TRUE' : ''}
          LIMIT 1`,
    );
    return rows[0] || null;
};

export const whatsappSourceIdentityChanged = (previous, next) => Boolean(previous) && [
    ['waba_id', 'wabaId'],
    ['phone_number_id', 'phoneNumberId'],
    ['meta_app_id', 'metaAppId'],
].some(([dbKey, inputKey]) => String(previous?.[dbKey] || '') !== String(next?.[inputKey] || ''));

const publicConnection = (row) => {
    if (!row) return null;
    return {
        id: row.id,
        businessPortfolioId: row.business_portfolio_id,
        wabaId: row.waba_id,
        phoneNumberId: row.phone_number_id,
        metaAppId: row.meta_app_id,
        status: row.connection_status,
        enabled: row.is_enabled,
        displayPhoneNumber: row.display_phone_number,
        verifiedBusinessName: row.verified_business_name,
        platformType: row.phone_platform_type,
        qualityRating: row.phone_quality_rating,
        hasAppSecret: Boolean(row.app_secret_ciphertext),
        hasAccessToken: Boolean(row.access_token_ciphertext),
        hasVerifyToken: Boolean(row.verify_token_ciphertext),
        appSecretMasked: maskSecretHint(row.app_secret_last4),
        accessTokenMasked: maskSecretHint(row.access_token_last4),
        validatedAt: row.validated_at,
        subscribedAt: row.subscribed_at,
        groupsLastSyncedAt: row.groups_last_synced_at,
        groupsSyncComplete: row.groups_sync_complete,
        lastErrorCode: row.last_error_code,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by_name,
    };
};

const decryptConnection = (row) => {
    if (!row) throw fail(409, 'Save WhatsApp Business settings first.', 'WHATSAPP_NOT_CONFIGURED');
    const appSecret = decryptWhatsAppSecret(row.app_secret_ciphertext, SECRET_PURPOSE.appSecret);
    const accessToken = decryptWhatsAppSecret(row.access_token_ciphertext, SECRET_PURPOSE.accessToken);
    return {
        row,
        appSecret,
        accessToken,
        appSecretProof: createAppSecretProof(accessToken, appSecret),
    };
};

const lastSyncSummary = async (connectionId, db = pool) => {
    if (!connectionId) return null;
    const { rows } = await db.query(
        `SELECT id, status, groups_seen, participants_seen, truncated,
                failed_groups, error_code, started_at, finished_at
           FROM integrations.whatsapp_group_sync_runs
          WHERE connection_id = $1
          ORDER BY started_at DESC, id DESC
          LIMIT 1`,
        [connectionId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
        id: row.id,
        status: row.status,
        groupsSeen: Number(row.groups_seen || 0),
        participantsSeen: Number(row.participants_seen || 0),
        truncated: row.truncated,
        failedGroups: Number(row.failed_groups || 0),
        errorCode: row.error_code,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
    };
};

export const getWhatsAppOverview = async () => {
    const row = await getConnectionRow();
    const resolvedCallback = resolveCallbackUrl(row);
    return {
        configured: Boolean(row),
        graphApiVersion: META_GRAPH_VERSION,
        callbackUrl: resolvedCallback.url,
        callbackConfigured: Boolean(resolvedCallback.url),
        callbackUrlSource: resolvedCallback.source,
        connection: publicConnection(row),
        lastGroupSync: await lastSyncSummary(row?.id),
        security: {
            credentialsEncrypted: true,
            secretsWriteOnly: true,
            webhookSignatureRequired: true,
        },
    };
};

export const saveWhatsAppConnection = async (input, actor, requestMeta) => {
    assertAdminActor(actor);
    const callbackUrlProvided = Object.prototype.hasOwnProperty.call(input || {}, 'webhookCallbackUrl');
    const values = {
        businessPortfolioId: cleanId(input?.businessPortfolioId, 'Business Portfolio ID', { optional: true }),
        wabaId: cleanId(input?.wabaId, 'WABA ID'),
        phoneNumberId: cleanId(input?.phoneNumberId, 'Phone Number ID'),
        metaAppId: cleanId(input?.metaAppId, 'Meta App ID'),
        appSecret: cleanSecret(input?.appSecret, 'App Secret', 512, 16),
        accessToken: cleanSecret(input?.accessToken, 'Access Token', 4096, 20),
        verifyToken: cleanSecret(input?.verifyToken, 'Webhook Verify Token', 512, 16),
        webhookCallbackUrl: callbackUrlProvided
            ? normalizeWhatsAppCallbackUrl(input?.webhookCallbackUrl)
            : undefined,
    };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const existing = await getConnectionRow(client);
        const sourceIdentityChanged = whatsappSourceIdentityChanged(existing, values);
        const webhookCallbackUrl = callbackUrlProvided
            ? values.webhookCallbackUrl
            : (existing?.webhook_callback_url || null);
        const missing = [];
        if (!values.appSecret && !existing?.app_secret_ciphertext) missing.push('App Secret');
        if (!values.accessToken && !existing?.access_token_ciphertext) missing.push('Access Token');
        if (!values.verifyToken && !existing?.verify_token_ciphertext) missing.push('Webhook Verify Token');
        if (!webhookCallbackUrl && !environmentCallbackUrl()) missing.push('Public Webhook Callback URL');
        if (missing.length) {
            throw fail(400, `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} required.`, 'WHATSAPP_SETTINGS_REQUIRED');
        }

        const appSecretCipher = values.appSecret
            ? encryptWhatsAppSecret(values.appSecret, SECRET_PURPOSE.appSecret)
            : existing.app_secret_ciphertext;
        const accessTokenCipher = values.accessToken
            ? encryptWhatsAppSecret(values.accessToken, SECRET_PURPOSE.accessToken)
            : existing.access_token_ciphertext;
        const verifyTokenCipher = values.verifyToken
            ? encryptWhatsAppSecret(values.verifyToken, SECRET_PURPOSE.verifyToken)
            : existing.verify_token_ciphertext;
        const who = safeActor(actor);

        const { rows } = await client.query(
            `INSERT INTO integrations.whatsapp_connections
                 (singleton_key, business_portfolio_id, waba_id, phone_number_id, meta_app_id,
                  app_secret_ciphertext, access_token_ciphertext, verify_token_ciphertext,
                  webhook_callback_url, app_secret_last4, access_token_last4, connection_status, is_enabled,
                  created_by_account_type, created_by_account_id, created_by_name,
                  updated_by_account_type, updated_by_account_id, updated_by_name)
             VALUES (TRUE,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',TRUE,$11,$12,$13,$11,$12,$13)
             ON CONFLICT (singleton_key) DO UPDATE SET
                 business_portfolio_id = EXCLUDED.business_portfolio_id,
                 waba_id = EXCLUDED.waba_id,
                 phone_number_id = EXCLUDED.phone_number_id,
                 meta_app_id = EXCLUDED.meta_app_id,
                 app_secret_ciphertext = EXCLUDED.app_secret_ciphertext,
                 access_token_ciphertext = EXCLUDED.access_token_ciphertext,
                 verify_token_ciphertext = EXCLUDED.verify_token_ciphertext,
                 webhook_callback_url = EXCLUDED.webhook_callback_url,
                 app_secret_last4 = EXCLUDED.app_secret_last4,
                 access_token_last4 = EXCLUDED.access_token_last4,
                 connection_status = 'draft',
                 is_enabled = TRUE,
                 validated_at = NULL,
                 subscribed_at = NULL,
                 groups_sync_complete = FALSE,
                 last_error_code = NULL,
                 updated_by_account_type = EXCLUDED.updated_by_account_type,
                 updated_by_account_id = EXCLUDED.updated_by_account_id,
                 updated_by_name = EXCLUDED.updated_by_name,
                 updated_at = NOW()
             RETURNING *`,
            [
                values.businessPortfolioId,
                values.wabaId,
                values.phoneNumberId,
                values.metaAppId,
                appSecretCipher,
                accessTokenCipher,
                verifyTokenCipher,
                webhookCallbackUrl,
                values.appSecret ? secretLastFour(values.appSecret) : existing.app_secret_last4,
                values.accessToken ? secretLastFour(values.accessToken) : existing.access_token_last4,
                who.accountType,
                who.accountId,
                who.name,
            ],
        );
        let saved = rows[0];
        if (sourceIdentityChanged) {
            /* A group cache belongs to one exact WABA + Phone Number ID.
               Never let groups/participants from the old source appear under
               newly saved identifiers, even as stale/inconclusive matches. */
            await client.query(
                `DELETE FROM integrations.whatsapp_groups WHERE connection_id = $1`,
                [saved.id],
            );
            const cleared = await client.query(
                `UPDATE integrations.whatsapp_connections
                    SET groups_last_synced_at = NULL,
                        groups_sync_complete = FALSE,
                        updated_at = NOW()
                  WHERE id = $1
                  RETURNING *`,
                [saved.id],
            );
            saved = cleared.rows[0] || saved;
        }
        await auditEvent(client, {
            connectionId: saved.id,
            eventType: 'settings_saved',
            actor,
            requestMeta,
            details: {
                identifiersUpdated: true,
                appSecretRotated: Boolean(values.appSecret),
                accessTokenRotated: Boolean(values.accessToken),
                verifyTokenRotated: Boolean(values.verifyToken),
                callbackUrlChanged: String(existing?.webhook_callback_url || '') !== String(webhookCallbackUrl || ''),
                groupCacheCleared: sourceIdentityChanged,
            },
        });
        await client.query('COMMIT');
        return { message: 'WhatsApp settings saved. Validate the connection next.', connection: publicConnection(saved) };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

const safeFailureDetails = (error) => ({
    code: String(error?.code || 'WHATSAPP_OPERATION_FAILED').slice(0, 80),
    metaCode: Number(error?.metaCode) || null,
    metaSubcode: Number(error?.metaSubcode) || null,
});

const recordOperationFailure = async ({ row, eventType, actor, requestMeta, error }) => {
    const details = safeFailureDetails(error);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `UPDATE integrations.whatsapp_connections
                SET connection_status = 'error', last_error_code = $2, updated_at = NOW()
              WHERE id = $1`,
            [row.id, details.code],
        );
        await auditEvent(client, { connectionId: row.id, eventType, actor, requestMeta, details });
        await client.query('COMMIT');
    } catch {
        await client.query('ROLLBACK').catch(() => {});
    } finally {
        client.release();
    }
};

const collectWabaPhones = async ({ row, accessToken, appSecretProof }) => {
    const phones = [];
    let after = null;
    for (let page = 0; page < 5; page += 1) {
        const response = await whatsappMetaClient.listWabaPhoneNumbers({
            wabaId: row.waba_id,
            accessToken,
            appSecretProof,
            after,
        });
        phones.push(...(Array.isArray(response.data) ? response.data : []));
        after = response?.paging?.cursors?.after || null;
        if (!after) break;
    }
    return phones;
};

export const validateWhatsAppConnection = async (actor, requestMeta) => {
    assertAdminActor(actor);
    const credentials = decryptConnection(await getConnectionRow(pool, { enabledOnly: true }));
    const { row, accessToken, appSecretProof } = credentials;

    try {
        const [app, phone, wabaPhones] = await Promise.all([
            whatsappMetaClient.getApp({ metaAppId: row.meta_app_id, accessToken, appSecretProof }),
            whatsappMetaClient.getPhoneNumber({ phoneNumberId: row.phone_number_id, accessToken, appSecretProof }),
            collectWabaPhones({ row, accessToken, appSecretProof }),
        ]);
        if (String(app.id) !== String(row.meta_app_id)) {
            throw fail(422, 'Meta App ID does not match the supplied access token.', 'META_APP_MISMATCH');
        }
        if (String(phone.id) !== String(row.phone_number_id)) {
            throw fail(422, 'Phone Number ID could not be validated.', 'META_PHONE_MISMATCH');
        }
        if (!wabaPhones.some((item) => String(item.id) === String(row.phone_number_id))) {
            throw fail(422, 'Phone Number ID does not belong to the supplied WABA ID.', 'META_WABA_PHONE_MISMATCH');
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows } = await client.query(
                `UPDATE integrations.whatsapp_connections
                    SET connection_status = 'validated',
                        display_phone_number = $2,
                        verified_business_name = $3,
                        phone_platform_type = $4,
                        phone_quality_rating = $5,
                        validated_at = NOW(), subscribed_at = NULL,
                        last_error_code = NULL, updated_at = NOW()
                  WHERE id = $1
                  RETURNING *`,
                [
                    row.id,
                    String(phone.display_phone_number || '').slice(0, 40) || null,
                    String(phone.verified_name || '').slice(0, 200) || null,
                    String(phone.platform_type || '').slice(0, 80) || null,
                    String(phone.quality_rating || '').slice(0, 80) || null,
                ],
            );
            await auditEvent(client, {
                connectionId: row.id,
                eventType: 'validation_succeeded',
                actor,
                requestMeta,
                details: { appIdMatched: true, wabaPhoneMatched: true },
            });
            await client.query('COMMIT');
            return { message: 'Meta IDs and credentials validated.', connection: publicConnection(rows[0]) };
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    } catch (error) {
        await recordOperationFailure({ row, eventType: 'validation_failed', actor, requestMeta, error });
        throw error;
    }
};

export const subscribeWhatsAppWebhook = async (actor, requestMeta) => {
    assertAdminActor(actor);
    const credentials = decryptConnection(await getConnectionRow(pool, { enabledOnly: true }));
    const { row, accessToken, appSecretProof } = credentials;
    if (!row.validated_at || !['validated', 'subscribed'].includes(row.connection_status)) {
        throw fail(409, 'Validate the WhatsApp connection before subscribing the webhook.', 'WHATSAPP_VALIDATE_FIRST');
    }
    if (!resolveCallbackUrl(row).url) {
        throw fail(409, 'Save a valid Public Webhook Callback URL before subscribing.', 'WHATSAPP_CALLBACK_NOT_CONFIGURED');
    }

    try {
        const response = await whatsappMetaClient.subscribeApp({
            wabaId: row.waba_id,
            accessToken,
            appSecretProof,
        });
        if (response.success !== true) {
            throw fail(502, 'Meta did not confirm the webhook subscription.', 'META_SUBSCRIPTION_UNCONFIRMED');
        }
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows } = await client.query(
                `UPDATE integrations.whatsapp_connections
                    SET connection_status = 'subscribed', subscribed_at = NOW(),
                        last_error_code = NULL, updated_at = NOW()
                  WHERE id = $1
                  RETURNING *`,
                [row.id],
            );
            await auditEvent(client, {
                connectionId: row.id,
                eventType: 'subscription_succeeded',
                actor,
                requestMeta,
                details: { callbackConfigured: true },
            });
            await client.query('COMMIT');
            return { message: 'App subscribed to the WhatsApp Business Account.', connection: publicConnection(rows[0]) };
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    } catch (error) {
        await recordOperationFailure({ row, eventType: 'subscription_failed', actor, requestMeta, error });
        throw error;
    }
};

const groupIdentity = (value) => String(value?.id || value?.group_id || '').trim();
const groupSubject = (value) => String(value?.subject || value?.name || value?.group_subject || '').trim().slice(0, 500) || null;
const groupsFromMetaResponse = (response) => {
    if (Array.isArray(response?.data)) return response.data;
    if (Array.isArray(response?.data?.groups)) return response.data.groups;
    if (Array.isArray(response?.groups)) return response.groups;
    return [];
};
const groupDetailFromMetaResponse = (response) => (
    response?.data && typeof response.data === 'object' && !Array.isArray(response.data)
        ? response.data
        : response
);
const metaTimestamp = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const numeric = Number(value);
    const date = Number.isFinite(numeric)
        ? new Date(numeric < 10_000_000_000 ? numeric * 1000 : numeric)
        : new Date(String(value));
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const groupParticipants = (detail) => {
    const provided = Array.isArray(detail?.participants)
        || Array.isArray(detail?.participants?.data)
        || Array.isArray(detail?.participant_list);
    const source = Array.isArray(detail?.participants)
        ? detail.participants
        : (Array.isArray(detail?.participants?.data)
            ? detail.participants.data
            : (Array.isArray(detail?.participant_list) ? detail.participant_list : []));
    const unique = new Map();
    for (const item of source.slice(0, 100)) {
        const waId = String(
            (typeof item === 'string' ? item : null)
            || item?.wa_id
            || item?.id
            || item?.phone_number
            || '',
        ).replace(/\D/g, '');
        if (!/^\d{8,15}$/.test(waId)) continue;
        unique.set(waId, {
            waId,
            phoneDigits: waId,
            role: String(item?.role || item?.type || '').slice(0, 50) || null,
        });
    }
    return { values: [...unique.values()], provided, sourceCount: source.length };
};

const mapConcurrent = async (items, concurrency, task) => {
    const results = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const index = next;
            next += 1;
            results[index] = await task(items[index], index);
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    return results;
};

export const syncWhatsAppGroups = async (actor, requestMeta) => {
    assertAdminActor(actor);
    const credentials = decryptConnection(await getConnectionRow(pool, { enabledOnly: true }));
    const { row, accessToken, appSecretProof } = credentials;
    if (row.connection_status !== 'subscribed') {
        throw fail(409, 'Validate and subscribe the official Cloud API connection before syncing groups.', 'WHATSAPP_SUBSCRIBE_FIRST');
    }

    const started = await pool.query(
        `INSERT INTO integrations.whatsapp_group_sync_runs (connection_id)
         VALUES ($1) RETURNING id`,
        [row.id],
    );
    const runId = started.rows[0].id;

    try {
        const response = await whatsappMetaClient.listGroups({
            phoneNumberId: row.phone_number_id,
            accessToken,
            appSecretProof,
            limit: WHATSAPP_GROUP_SYNC_LIMIT,
        });
        const metaGroups = groupsFromMetaResponse(response);
        const listed = metaGroups
            .filter((item) => groupIdentity(item))
            .slice(0, WHATSAPP_GROUP_SYNC_LIMIT);
        const truncated = Boolean(response?.paging?.cursors?.after)
            || Boolean(response?.data?.paging?.cursors?.after)
            || metaGroups.length > WHATSAPP_GROUP_SYNC_LIMIT;

        const fetched = await mapConcurrent(listed, 5, async (listedGroup) => {
            const id = groupIdentity(listedGroup);
            try {
                const detailResponse = await whatsappMetaClient.getGroup({
                    groupId: id,
                    accessToken,
                    appSecretProof,
                });
                const detail = groupDetailFromMetaResponse(detailResponse);
                const participantPayload = groupParticipants(detail);
                const participants = participantPayload.values;
                const hasReportedTotal = (
                    detail?.total_participant_count !== null
                    && detail?.total_participant_count !== undefined
                ) || (
                    detail?.participant_count !== null
                    && detail?.participant_count !== undefined
                ) || (
                    detail?.participants?.summary?.total_count !== null
                    && detail?.participants?.summary?.total_count !== undefined
                );
                const summaryCount = Number(
                    detail?.total_participant_count
                    ?? detail?.participant_count
                    ?? detail?.participants?.summary?.total_count
                    ?? participants.length,
                );
                const participantCount = Number.isFinite(summaryCount) && summaryCount >= 0
                    ? summaryCount
                    : participants.length;
                return {
                    id,
                    subject: groupSubject(detail) || groupSubject(listedGroup),
                    participantCount,
                    createdOnMeta: metaTimestamp(
                        detail?.creation_timestamp
                        ?? detail?.creation_time
                        ?? listedGroup?.creation_timestamp
                        ?? listedGroup?.creation_time,
                    ),
                    participants,
                    participantSnapshotReceived: participantPayload.provided,
                    /* Meta can return a total count while omitting or replacing
                       some phone-addressable wa_id values (for example BSUID-
                       only participants). Absence is not conclusive unless every
                       reported participant was captured. */
                    complete: participantPayload.provided
                        && participantPayload.sourceCount === participants.length
                        && (!hasReportedTotal || participantCount === participants.length),
                };
            } catch (error) {
                return {
                    id,
                    subject: groupSubject(listedGroup),
                    participantCount: null,
                    createdOnMeta: metaTimestamp(listedGroup?.creation_timestamp ?? listedGroup?.creation_time),
                    participants: [],
                    participantSnapshotReceived: false,
                    complete: false,
                    errorCode: String(error?.code || 'META_GROUP_DETAIL_FAILED').slice(0, 80),
                };
            }
        });

        const failedGroups = fetched.filter((group) => !group.complete).length;
        const syncComplete = !truncated && failedGroups === 0;
        const participantsSeen = fetched.reduce((sum, group) => sum + group.participants.length, 0);
        const runStatus = syncComplete ? 'success' : 'partial';
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            for (const group of fetched) {
                await client.query(
                    `INSERT INTO integrations.whatsapp_groups
                         (connection_id, group_id, subject, participant_count,
                          participants_complete, is_active, created_on_meta,
                          first_seen_at, last_seen_at, last_sync_run_id)
                     VALUES ($1,$2,$3,$4,$5,TRUE,$6,NOW(),NOW(),$7)
                     ON CONFLICT (connection_id, group_id) DO UPDATE SET
                         subject = COALESCE(EXCLUDED.subject, integrations.whatsapp_groups.subject),
                         participant_count = COALESCE(EXCLUDED.participant_count, integrations.whatsapp_groups.participant_count),
                         participants_complete = EXCLUDED.participants_complete,
                         is_active = TRUE,
                         created_on_meta = COALESCE(EXCLUDED.created_on_meta, integrations.whatsapp_groups.created_on_meta),
                         last_seen_at = NOW(),
                         last_sync_run_id = EXCLUDED.last_sync_run_id`,
                    [row.id, group.id, group.subject, group.participantCount, group.complete, group.createdOnMeta, runId],
                );
                if (group.participantSnapshotReceived) {
                    await client.query(
                        `DELETE FROM integrations.whatsapp_group_participants
                          WHERE connection_id = $1 AND group_id = $2`,
                        [row.id, group.id],
                    );
                    for (const participant of group.participants) {
                        await client.query(
                            `INSERT INTO integrations.whatsapp_group_participants
                                 (connection_id, group_id, wa_id, phone_digits,
                                  participant_role, first_seen_at, last_seen_at, last_sync_run_id)
                             VALUES ($1,$2,$3,$4,$5,NOW(),NOW(),$6)`,
                            [row.id, group.id, participant.waId, participant.phoneDigits, participant.role, runId],
                        );
                    }
                }
            }
            if (syncComplete) {
                await client.query(
                    `UPDATE integrations.whatsapp_groups
                        SET is_active = FALSE
                      WHERE connection_id = $1
                        AND is_active = TRUE
                        AND last_sync_run_id IS DISTINCT FROM $2`,
                    [row.id, runId],
                );
            }
            await client.query(
                `UPDATE integrations.whatsapp_group_sync_runs
                    SET status = $2, groups_seen = $3, participants_seen = $4,
                        truncated = $5, failed_groups = $6, finished_at = NOW()
                  WHERE id = $1`,
                [runId, runStatus, fetched.length, participantsSeen, truncated, failedGroups],
            );
            await client.query(
                `UPDATE integrations.whatsapp_connections
                    SET groups_last_synced_at = NOW(), groups_sync_complete = $2,
                        last_error_code = $3, updated_at = NOW()
                  WHERE id = $1`,
                [row.id, syncComplete, syncComplete ? null : 'WHATSAPP_GROUP_SYNC_PARTIAL'],
            );
            await auditEvent(client, {
                connectionId: row.id,
                eventType: syncComplete ? 'groups_sync_succeeded' : 'groups_sync_partial',
                actor,
                requestMeta,
                details: { groupsSeen: fetched.length, participantsSeen, truncated, failedGroups },
            });
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }

        return {
            message: syncComplete
                ? 'WhatsApp groups and participants refreshed.'
                : 'Group cache refreshed partially. Missing details remain inconclusive.',
            status: runStatus,
            groupsSeen: fetched.length,
            participantsSeen,
            truncated,
            failedGroups,
            complete: syncComplete,
        };
    } catch (error) {
        const details = safeFailureDetails(error);
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `UPDATE integrations.whatsapp_group_sync_runs
                    SET status = 'failed', error_code = $2, finished_at = NOW()
                  WHERE id = $1`,
                [runId, details.code],
            );
            await client.query(
                `UPDATE integrations.whatsapp_connections
                    SET groups_sync_complete = FALSE, last_error_code = $2, updated_at = NOW()
                  WHERE id = $1`,
                [row.id, details.code],
            );
            await auditEvent(client, {
                connectionId: row.id,
                eventType: 'groups_sync_failed',
                actor,
                requestMeta,
                details,
            });
            await client.query('COMMIT');
        } catch {
            await client.query('ROLLBACK').catch(() => {});
        } finally {
            client.release();
        }
        throw error;
    }
};

const cleanSearch = (value) => String(value || '').trim().slice(0, 100);

export const listWhatsAppGroups = async ({ page = 1, search = '' } = {}) => {
    const connection = await getConnectionRow(pool, { enabledOnly: true });
    if (!connection) {
        return { rows: [], page: 1, pageCount: 1, total: 0, pageSize: WHATSAPP_GROUP_PAGE_SIZE, sync: null };
    }
    const currentPage = Math.max(1, Math.trunc(Number(page) || 1));
    const q = cleanSearch(search);
    const params = [connection.id];
    let filter = 'WHERE g.connection_id = $1 AND g.is_active = TRUE';
    if (q) {
        params.push(`%${q}%`);
        filter += ` AND (g.subject ILIKE $${params.length} OR g.group_id ILIKE $${params.length})`;
    }
    const count = await pool.query(
        `SELECT COUNT(*)::int AS total FROM integrations.whatsapp_groups g ${filter}`,
        params,
    );
    const total = Number(count.rows[0]?.total || 0);
    const pageCount = Math.max(1, Math.ceil(total / WHATSAPP_GROUP_PAGE_SIZE));
    const safePage = Math.min(currentPage, pageCount);
    const listParams = [...params, WHATSAPP_GROUP_PAGE_SIZE, (safePage - 1) * WHATSAPP_GROUP_PAGE_SIZE];
    const { rows } = await pool.query(
        `SELECT g.group_id, g.subject, g.participant_count,
                g.participants_complete, g.last_seen_at
           FROM integrations.whatsapp_groups g
           ${filter}
          ORDER BY LOWER(COALESCE(g.subject, '')), g.group_id
          LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
    );
    return {
        rows: rows.map((row) => ({
            groupId: row.group_id,
            subject: row.subject,
            participantCount: row.participant_count,
            participantsComplete: row.participants_complete,
            lastSeenAt: row.last_seen_at,
        })),
        page: safePage,
        pageCount,
        total,
        pageSize: WHATSAPP_GROUP_PAGE_SIZE,
        sync: await lastSyncSummary(connection.id),
    };
};

export const normalizeWhatsAppNumber = (value) => {
    let digits = String(value || '').replace(/\D/g, '');
    let assumedCountryCode = false;
    if (digits.length === 10) {
        digits = `91${digits}`;
        assumedCountryCode = true;
    } else if (digits.length === 11 && digits.startsWith('0')) {
        digits = `91${digits.slice(1)}`;
        assumedCountryCode = true;
    }
    if (!/^\d{8,15}$/.test(digits)) {
        throw fail(400, 'Enter a valid WhatsApp number with country code.', 'WHATSAPP_NUMBER_INVALID');
    }
    return { digits, assumedCountryCode };
};

export const lookupWhatsAppNumberGroups = async (number) => {
    const connection = await getConnectionRow(pool, { enabledOnly: true });
    if (!connection) throw fail(409, 'Connect WhatsApp Business before looking up groups.', 'WHATSAPP_NOT_CONFIGURED');
    const normalized = normalizeWhatsAppNumber(number);
    const { rows } = await pool.query(
        `SELECT g.group_id, g.subject, g.participant_count, g.last_seen_at
           FROM integrations.whatsapp_group_participants p
           JOIN integrations.whatsapp_groups g
             ON g.connection_id = p.connection_id AND g.group_id = p.group_id
          WHERE p.connection_id = $1
            AND p.phone_digits = $2
            AND g.is_active = TRUE
          ORDER BY LOWER(COALESCE(g.subject, '')), g.group_id`,
        [connection.id, normalized.digits],
    );
    const syncedAt = connection.groups_last_synced_at ? new Date(connection.groups_last_synced_at) : null;
    const ageMs = syncedAt && Number.isFinite(syncedAt.getTime()) ? Date.now() - syncedAt.getTime() : null;
    const stale = ageMs === null || ageMs > WHATSAPP_GROUP_CACHE_TTL_MS;
    const complete = Boolean(connection.groups_sync_complete);
    const conclusive = complete && !stale;
    let reason = null;
    if (!syncedAt) reason = 'GROUP_CACHE_NOT_SYNCED';
    else if (stale) reason = 'GROUP_CACHE_STALE';
    else if (!complete) reason = 'GROUP_CACHE_INCOMPLETE';

    return {
        number: normalized.digits,
        assumedCountryCode: normalized.assumedCountryCode,
        isMember: rows.length > 0,
        conclusive,
        reason,
        syncedAt,
        matches: rows.map((row) => ({
            groupId: row.group_id,
            subject: row.subject,
            participantCount: row.participant_count,
            lastSeenAt: row.last_seen_at,
        })),
        message: conclusive
            ? (rows.length ? `Number found in ${rows.length} active group${rows.length === 1 ? '' : 's'}.` : 'Number was not found in the connected phone number\'s active groups.')
            : (rows.length
                ? `Cached matches found, but refresh groups before treating the result as final.`
                : 'No cached match found, but the group cache is not complete and fresh. The result is inconclusive.'),
    };
};

export const verifyWhatsAppWebhookChallenge = async ({ mode, verifyToken }) => {
    if (String(mode || '') !== 'subscribe') return false;
    const row = await getConnectionRow(pool, { enabledOnly: true });
    if (!row) return false;
    const stored = decryptWhatsAppSecret(row.verify_token_ciphertext, SECRET_PURPOSE.verifyToken);
    return timingSafeTextEqual(verifyToken, stored);
};

/** Verify HMAC over the exact raw bytes before parsing JSON. */
export const verifyAndParseWhatsAppWebhook = async ({ rawBody, signature }) => {
    if (!Buffer.isBuffer(rawBody)) {
        throw fail(400, 'Webhook body must be received as raw JSON bytes.', 'WHATSAPP_WEBHOOK_RAW_BODY_REQUIRED');
    }
    const row = await getConnectionRow(pool, { enabledOnly: true });
    if (!row) throw fail(503, 'WhatsApp webhook is not configured.', 'WHATSAPP_NOT_CONFIGURED');
    const appSecret = decryptWhatsAppSecret(row.app_secret_ciphertext, SECRET_PURPOSE.appSecret);
    if (!verifyMetaSignature(rawBody, signature, appSecret)) {
        throw fail(401, 'Webhook signature is invalid.', 'WHATSAPP_WEBHOOK_SIGNATURE_INVALID');
    }

    let payload;
    try { payload = JSON.parse(rawBody.toString('utf8')); }
    catch { throw fail(400, 'Webhook JSON is invalid.', 'WHATSAPP_WEBHOOK_JSON_INVALID'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw fail(400, 'Webhook payload is invalid.', 'WHATSAPP_WEBHOOK_PAYLOAD_INVALID');
    }
    return {
        object: String(payload.object || '').slice(0, 80) || null,
        entryCount: Array.isArray(payload.entry) ? payload.entry.length : 0,
    };
};
