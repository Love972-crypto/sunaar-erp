import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';

import { pool } from '../src/config/db.js';
import {
    decryptWhatsAppSecret,
    encryptWhatsAppSecret,
    verifyMetaSignature,
} from '../src/utils/whatsappCredentialVault.js';
import {
    META_GRAPH_ORIGIN,
    META_GRAPH_VERSION,
    createWhatsAppMetaClient,
} from '../src/services/whatsappMetaClient.service.js';
import {
    getWhatsAppOverview,
    normalizeWhatsAppCallbackUrl,
    saveWhatsAppConnection,
    whatsappSourceIdentityChanged,
} from '../src/services/whatsappBusiness.service.js';
import whatsappWebhookRoutes from '../src/routes/whatsappWebhook.routes.js';

const ENV_KEY = Buffer.alloc(32, 7).toString('base64');

const withCredentialKey = async (fn) => {
    const before = process.env.WHATSAPP_CREDENTIALS_KEY;
    process.env.WHATSAPP_CREDENTIALS_KEY = ENV_KEY;
    try { return await fn(); }
    finally {
        if (before === undefined) delete process.env.WHATSAPP_CREDENTIALS_KEY;
        else process.env.WHATSAPP_CREDENTIALS_KEY = before;
    }
};

test('WhatsApp credentials use authenticated encryption and purpose binding', async () => {
    await withCredentialKey(async () => {
        const first = encryptWhatsAppSecret('top-secret-token', 'access-token');
        const second = encryptWhatsAppSecret('top-secret-token', 'access-token');
        assert.notEqual(first, second, 'a fresh random IV must produce a different envelope');
        assert.equal(decryptWhatsAppSecret(first, 'access-token'), 'top-secret-token');
        assert.throws(
            () => decryptWhatsAppSecret(first, 'app-secret'),
            (error) => error.code === 'WHATSAPP_CREDENTIAL_DECRYPT_FAILED',
            'ciphertext cannot be moved between credential fields',
        );
        assert.doesNotMatch(first, /top-secret-token/);
    });
});

test('WhatsApp credential vault never falls back to JWT_SECRET', () => {
    const oldKey = process.env.WHATSAPP_CREDENTIALS_KEY;
    const oldJwt = process.env.JWT_SECRET;
    delete process.env.WHATSAPP_CREDENTIALS_KEY;
    process.env.JWT_SECRET = 'this-jwt-secret-is-long-but-must-never-encrypt-whatsapp';
    try {
        assert.throws(
            () => encryptWhatsAppSecret('secret', 'access-token'),
            (error) => error.code === 'WHATSAPP_CREDENTIAL_KEY_INVALID',
        );
    } finally {
        if (oldKey === undefined) delete process.env.WHATSAPP_CREDENTIALS_KEY;
        else process.env.WHATSAPP_CREDENTIALS_KEY = oldKey;
        if (oldJwt === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = oldJwt;
    }
});

test('WhatsApp credential key cannot be the JWT signing key', () => {
    const oldKey = process.env.WHATSAPP_CREDENTIALS_KEY;
    const oldJwt = process.env.JWT_SECRET;
    process.env.WHATSAPP_CREDENTIALS_KEY = ENV_KEY;
    process.env.JWT_SECRET = ENV_KEY;
    try {
        assert.throws(
            () => encryptWhatsAppSecret('secret', 'access-token'),
            (error) => error.code === 'WHATSAPP_CREDENTIAL_KEY_INVALID',
        );
    } finally {
        if (oldKey === undefined) delete process.env.WHATSAPP_CREDENTIALS_KEY;
        else process.env.WHATSAPP_CREDENTIALS_KEY = oldKey;
        if (oldJwt === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = oldJwt;
    }
});

test('Meta signature verification is exact and rejects tampering', () => {
    const body = Buffer.from('{"object":"whatsapp_business_account"}');
    const secret = 'app-secret';
    const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
    assert.equal(verifyMetaSignature(body, signature, secret), true);
    assert.equal(verifyMetaSignature(Buffer.from(`${body} `), signature, secret), false);
    assert.equal(verifyMetaSignature(body, 'sha256=bad', secret), false);
});

test('admin-entered webhook callback accepts any safe public HTTPS endpoint', () => {
    assert.equal(
        normalizeWhatsAppCallbackUrl('https://n8n-a1nf.srv1541408.hstgr.cloud/webhook/whatsapp_new'),
        'https://n8n-a1nf.srv1541408.hstgr.cloud/webhook/whatsapp_new',
    );
    assert.equal(
        normalizeWhatsAppCallbackUrl('https://hooks.example.test/custom/meta?workflow=whatsapp'),
        'https://hooks.example.test/custom/meta?workflow=whatsapp',
    );
    assert.equal(
        normalizeWhatsAppCallbackUrl('http://localhost:5678/webhook/whatsapp_new'),
        'http://localhost:5678/webhook/whatsapp_new',
    );
    assert.equal(
        normalizeWhatsAppCallbackUrl('https://api.example.test', { forceErpWebhookPath: true }),
        'https://api.example.test/api/integrations/whatsapp/webhook',
    );
    for (const invalid of [
        'http://api.example.test/api/integrations/whatsapp/webhook',
        'https://user:password@api.example.test/api/integrations/whatsapp/webhook',
        'https://api.example.test/webhook#private-fragment',
        'ftp://api.example.test/webhook',
    ]) {
        assert.throws(
            () => normalizeWhatsAppCallbackUrl(invalid),
            (error) => error.code === 'WHATSAPP_CALLBACK_URL_INVALID',
            invalid,
        );
    }
});

test('Meta client pins origin/version and keeps token out of URLs', async () => {
    assert.equal(META_GRAPH_VERSION, 'v26.0');
    let seen;
    const client = createWhatsAppMetaClient({
        fetchImpl: async (url, options) => {
            seen = { url: String(url), options };
            return new Response(JSON.stringify({ id: '123456' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        },
    });
    await client.getPhoneNumber({
        phoneNumberId: '123456',
        accessToken: 'EAAG-sensitive-access-token',
        appSecretProof: 'safe-proof',
    });

    const parsed = new URL(seen.url);
    assert.equal(parsed.origin, META_GRAPH_ORIGIN);
    assert.match(parsed.pathname, new RegExp(`^/${META_GRAPH_VERSION}/123456$`));
    assert.equal(parsed.searchParams.get('appsecret_proof'), 'safe-proof');
    assert.doesNotMatch(seen.url, /EAAG-sensitive-access-token/);
    assert.equal(seen.options.headers.Authorization, 'Bearer EAAG-sensitive-access-token');
});

test('Meta client rejects path injection before making a request', () => {
    let called = false;
    const client = createWhatsAppMetaClient({
        fetchImpl: async () => { called = true; return new Response('{}'); },
    });
    assert.throws(
        () => client.getPhoneNumber({
            phoneNumberId: '../me?access_token=leak',
            accessToken: 'token',
            appSecretProof: 'proof',
        }),
        (error) => error.code === 'WHATSAPP_ID_INVALID',
    );
    assert.equal(called, false);
});

test('Meta errors are reduced to safe codes and do not echo response text', async () => {
    const sensitiveText = 'bad request contained EAAG-secret-value';
    const client = createWhatsAppMetaClient({
        fetchImpl: async () => new Response(JSON.stringify({
            error: { code: 190, message: sensitiveText },
        }), { status: 401, headers: { 'Content-Type': 'application/json' } }),
    });
    await assert.rejects(
        () => client.getPhoneNumber({
            phoneNumberId: '123456',
            accessToken: 'EAAG-secret-value',
            appSecretProof: 'proof',
        }),
        (error) => {
            assert.equal(error.code, 'META_TOKEN_REJECTED');
            assert.doesNotMatch(error.message, /EAAG-secret-value|bad request contained/);
            return true;
        },
    );
});

test('admin overview never returns encrypted credential columns', async () => {
    const originalQuery = pool.query;
    pool.query = async (sql) => {
        if (/SELECT \*\s+FROM integrations\.whatsapp_connections/i.test(sql)) {
            return {
                rows: [{
                    id: 1,
                    singleton_key: true,
                    waba_id: '111111',
                    phone_number_id: '222222',
                    meta_app_id: '333333',
                    connection_status: 'draft',
                    is_enabled: true,
                    app_secret_ciphertext: 'v1.secret-app-cipher',
                    access_token_ciphertext: 'v1.secret-token-cipher',
                    verify_token_ciphertext: 'v1.secret-verify-cipher',
                    webhook_callback_url: 'https://api.example.test/api/integrations/whatsapp/webhook',
                    app_secret_last4: 'a123',
                    access_token_last4: 't456',
                }],
                rowCount: 1,
            };
        }
        return { rows: [], rowCount: 0 };
    };
    try {
        const overview = await getWhatsAppOverview();
        const serialized = JSON.stringify(overview);
        assert.doesNotMatch(serialized, /secret-app-cipher|secret-token-cipher|secret-verify-cipher/);
        assert.equal(overview.connection.hasAppSecret, true);
        assert.equal(overview.connection.hasAccessToken, true);
        assert.equal(overview.connection.hasVerifyToken, true);
        assert.equal(Object.hasOwn(overview.connection, 'verifyToken'), false);
        assert.equal(overview.callbackUrl, 'https://api.example.test/api/integrations/whatsapp/webhook');
        assert.equal(overview.callbackUrlSource, 'admin');
    } finally {
        pool.query = originalQuery;
    }
});

test('overview reports environment source when an invalid stored callback falls back safely', async () => {
    const originalQuery = pool.query;
    const originalBaseUrl = process.env.WHATSAPP_PUBLIC_BASE_URL;
    process.env.WHATSAPP_PUBLIC_BASE_URL = 'https://fallback.example.test';
    pool.query = async (sql) => {
        if (/SELECT \*\s+FROM integrations\.whatsapp_connections/i.test(sql)) {
            return {
                rows: [{
                    id: 1,
                    waba_id: '111111',
                    phone_number_id: '222222',
                    meta_app_id: '333333',
                    connection_status: 'draft',
                    is_enabled: true,
                    webhook_callback_url: 'http://api.example.test/not-a-public-https-webhook',
                }],
                rowCount: 1,
            };
        }
        return { rows: [], rowCount: 0 };
    };
    try {
        const overview = await getWhatsAppOverview();
        assert.equal(
            overview.callbackUrl,
            'https://fallback.example.test/api/integrations/whatsapp/webhook',
        );
        assert.equal(overview.callbackUrlSource, 'environment');
    } finally {
        pool.query = originalQuery;
        if (originalBaseUrl === undefined) delete process.env.WHATSAPP_PUBLIC_BASE_URL;
        else process.env.WHATSAPP_PUBLIC_BASE_URL = originalBaseUrl;
    }
});

test('changing the WABA/Phone source clears the old cross-number group cache', async () => {
    assert.equal(whatsappSourceIdentityChanged({
        waba_id: '111111', phone_number_id: '222222', meta_app_id: '333333',
    }, {
        wabaId: '111111', phoneNumberId: '222222', metaAppId: '333333',
    }), false);
    assert.equal(whatsappSourceIdentityChanged({
        waba_id: '111111', phone_number_id: '222222', meta_app_id: '333333',
    }, {
        wabaId: '111111', phoneNumberId: '999999', metaAppId: '333333',
    }), true);

    await withCredentialKey(async () => {
        const existing = {
            id: 1,
            singleton_key: true,
            business_portfolio_id: null,
            waba_id: '111111',
            phone_number_id: '222222',
            meta_app_id: '333333',
            app_secret_ciphertext: encryptWhatsAppSecret('existing-app-secret', 'app-secret'),
            access_token_ciphertext: encryptWhatsAppSecret('existing-access-token-value', 'access-token'),
            verify_token_ciphertext: encryptWhatsAppSecret('existing-verify-token', 'verify-token'),
            webhook_callback_url: 'https://api.example.test/api/integrations/whatsapp/webhook',
            app_secret_last4: 'cret',
            access_token_last4: 'alue',
            connection_status: 'subscribed',
            is_enabled: true,
        };
        const calls = [];
        const originalConnect = pool.connect;
        const client = {
            release() {},
            async query(sql, params = []) {
                calls.push({ sql, params });
                if (/SELECT \*\s+FROM integrations\.whatsapp_connections/i.test(sql)) {
                    return { rows: [existing], rowCount: 1 };
                }
                if (/INSERT INTO integrations\.whatsapp_connections/i.test(sql)) {
                    return {
                        rows: [{
                            ...existing,
                            waba_id: '111111',
                            phone_number_id: '999999',
                            meta_app_id: '333333',
                            connection_status: 'draft',
                        }],
                        rowCount: 1,
                    };
                }
                if (/UPDATE integrations\.whatsapp_connections/i.test(sql) && /groups_last_synced_at/i.test(sql)) {
                    return { rows: [{ ...existing, phone_number_id: '999999', groups_last_synced_at: null }], rowCount: 1 };
                }
                return { rows: [], rowCount: 1 };
            },
        };
        pool.connect = async () => client;
        try {
            await saveWhatsAppConnection({
                businessPortfolioId: '',
                wabaId: '111111',
                phoneNumberId: '999999',
                metaAppId: '333333',
                verifyToken: 'n8n-verify_12345',
            }, {
                id: 7,
                role: 'admin',
                account_type: 'admin',
                full_name: 'Test Admin',
            }, {});
        } finally {
            pool.connect = originalConnect;
        }
        assert.ok(
            calls.some(({ sql }) => /DELETE FROM integrations\.whatsapp_groups/i.test(sql)),
            'old groups (and cascading participants) must be removed before commit',
        );
        const saveCall = calls.find(({ sql }) => /INSERT INTO integrations\.whatsapp_connections/i.test(sql));
        assert.equal(decryptWhatsAppSecret(saveCall.params[6], 'verify-token'), 'n8n-verify_12345');
        assert.equal(saveCall.params[7], 'https://api.example.test/api/integrations/whatsapp/webhook');
    });
});

test('public webhook router verifies HMAC over raw bytes before JSON parsing', async () => {
    await withCredentialKey(async () => {
        const appSecret = 'webhook-app-secret';
        const encrypted = encryptWhatsAppSecret(appSecret, 'app-secret');
        const originalQuery = pool.query;
        pool.query = async (sql) => {
            if (/FROM integrations\.whatsapp_connections/i.test(sql)) {
                return {
                    rows: [{
                        id: 1,
                        is_enabled: true,
                        app_secret_ciphertext: encrypted,
                    }],
                    rowCount: 1,
                };
            }
            return { rows: [], rowCount: 0 };
        };

        const app = express();
        /* Production must mount this router before express.json(). */
        app.use('/api/integrations/whatsapp/webhook', whatsappWebhookRoutes);
        app.use(express.json());
        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();

        const post = async (raw, secretForSignature) => {
            const signature = `sha256=${crypto.createHmac('sha256', secretForSignature).update(raw).digest('hex')}`;
            const response = await fetch(`http://127.0.0.1:${port}/api/integrations/whatsapp/webhook`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Hub-Signature-256': signature,
                },
                body: raw,
            });
            return { status: response.status, body: await response.json() };
        };

        try {
            const raw = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
            assert.equal((await post(raw, appSecret)).status, 200);
            assert.equal((await post(raw, 'wrong-secret')).status, 401);

            const invalidJson = Buffer.from('{"object":');
            const invalid = await post(invalidJson, appSecret);
            assert.equal(invalid.status, 400, 'valid HMAC reaches JSON parsing only after authentication');
        } finally {
            await new Promise((resolve) => server.close(resolve));
            pool.query = originalQuery;
        }
    });
});
