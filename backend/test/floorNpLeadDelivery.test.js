import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { deliverNextFloorNpLead, floorNpWebhookConfig, startFloorNpLeadWorker } from '../src/cron/floorNpLeadDelivery.js';

const origin = 'https://crmapi.anvatrix.org';
const path = '/v1/public/lead-webhooks/wh_' + 'X'.repeat(24);
const url = origin + path;
const config = floorNpWebhookConfig({ ERP_CRM_NP_WEBHOOK_URL: url, ERP_CRM_NP_WEBHOOK_SECRET: 'test-only' });
const visit = {
    visit_id: '9007199254740993', attempts: 1, status: 'closed', purchased: false,
    customer_name: 'Sample Customer', customer_mobile: '7823560194', visit_date: '2026-12-04', token_no: 12,
    branch_code: 'ABC', branch_name: 'Sample Showroom', rso_name: 'Sample RSO', rso_code: 'A17',
    not_purchased_reason: 'other', not_purchased_note: 'Wanted a different setting.',
};
const completed = (status) => Response.json({ ok: true, status });

function queue(...rows) {
    const results = [];
    return {
        results,
        async query(_sql, params) {
            if (params) { results.push(params); return { rowCount: 1 }; }
            return { rows: rows.splice(0, 1) };
        },
    };
}

test('disabled workers do not touch the database; native credential URLs require a pinned HTTPS origin', () => {
    const db = { query: assert.fail };
    assert.equal(startFloorNpLeadWorker(db, {}), undefined);
    assert.equal(config.url, url);
    const configFor = (endpoint, trusted) => floorNpWebhookConfig({
        ERP_CRM_NP_WEBHOOK_URL: endpoint, ERP_CRM_NP_WEBHOOK_ORIGIN: trusted,
        ERP_CRM_NP_WEBHOOK_SECRET: 'test-only',
    });
    for (const secret of [undefined, '', '  ']) assert.throws(() => floorNpWebhookConfig({
        ERP_CRM_NP_WEBHOOK_URL: url, ERP_CRM_NP_WEBHOOK_SECRET: secret,
    }), /^Error: invalid_webhook_config$/);
    for (const endpoint of [
        url.replace('https:', 'http:'), url.replace('crmapi.', 'other.'), url + '?x=1', url + '#key',
        url.replace('//', '//token@'), url.replace('/public/', '/private/'), url.slice(0, -1),
    ]) assert.throws(() => configFor(endpoint), /^Error: invalid_webhook_config$/);
    for (const host of ['127.0.0.1', '[::1]', 'localhost', 'other.internal']) {
        assert.throws(() => configFor('https://' + host + path, 'https://' + host), /invalid_webhook_config/);
    }
    const custom = 'https://crm.example.org';
    assert.equal(configFor(custom + path, custom).url, custom + path);
});

test('each visit has a stable exact ID, real contact, note and HMAC over the exact JSON body', async () => {
    const db = queue(visit, { ...visit, attempts: 2 }, { ...visit, visit_id: '9007199254740994' });
    const ids = [];
    const send = async (endpoint, init) => {
        assert.equal(endpoint, url);
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'error');
        assert.ok(init.signal instanceof AbortSignal);
        const expected = createHmac('sha256', 'test-only').update(init.body).digest('hex');
        assert.equal(init.headers['X-Anvatrix-Signature'], 'sha256=' + expected);
        const payload = JSON.parse(init.body);
        assert.equal(payload.phone, '+917823560194');
        assert.equal(payload.name, visit.customer_name);
        assert.equal(payload.event_note, payload.message);
        for (const field of ['Sample Showroom', 'Sample RSO', 'Other', visit.not_purchased_note, '2026-12-04']) {
            assert.ok(payload.message.includes(field));
        }
        assert.equal(payload.consent, undefined);
        ids.push(payload.event_id);
        return completed(['created', 'deduped', 'merged'][ids.length - 1]);
    };
    for (let i = 0; i < 3; ++i) assert.equal(await deliverNextFloorNpLead(db, config, send), true);
    assert.equal(await deliverNextFloorNpLead(db, config, send), false);
    assert.equal(ids[0], 'sunaar-erp:floor-non-purchase:9007199254740993');
    assert.equal(ids[1], ids[0]);
    assert.notEqual(ids[2], ids[0]);
    assert.deepEqual(db.results.map(r => r.slice(2)), Array(3).fill([true, null, null]));
});

test('a missing or dummy phone never produces a lead, and an ineligible visit is terminal', async () => {
    const db = queue({ ...visit, customer_mobile: null }, { ...visit, customer_mobile: '9999999999' },
        { ...visit, purchased: true }, { ...visit, status: 'attending' });
    let requests = 0;
    while (await deliverNextFloorNpLead(db, config, () => { requests++; })) { /* drain */ }
    assert.equal(requests, 0);
    assert.deepEqual(db.results.map(r => r.slice(2)), [
        [false, 'missing_valid_phone', 21600], [false, 'missing_valid_phone', 21600],
        [false, 'visit_ineligible', null], [false, 'visit_ineligible', null],
    ]);
});

test('a lost acknowledgement is retryable, a suppressed contact stays suppressed and errors cannot store PII', async () => {
    const db = queue(visit, { ...visit, attempts: 2 }, { ...visit, attempts: 3 }, { ...visit, attempts: 4 });
    await deliverNextFloorNpLead(db, config, async () => { throw new Error(url + visit.customer_name); });
    await deliverNextFloorNpLead(db, config, async () => Response.json({ ok: true, status: 'unknown' }));
    await deliverNextFloorNpLead(db, config, async () => completed('deduped'));
    await deliverNextFloorNpLead(db, config, async () => completed('suppressed'));
    assert.deepEqual(db.results.map(r => r.slice(2)), [
        [false, 'crm_request_failed', 30], [false, 'crm_invalid_ack', 60],
        [true, null, null], [false, 'crm_suppressed', null],
    ]);
});

test('Retry-After, bounded backoff and per-row progress do not block the next healthy lead', async () => {
    const db = queue(visit, { ...visit, attempts: 300 }, { ...visit, visit_id: '42', customer_name: '' });
    await deliverNextFloorNpLead(db, config, async () => new Response('ignored', {
        status: 503, headers: { 'Retry-After': '3600' },
    }));
    await deliverNextFloorNpLead(db, config, async () => new Response(null, {
        status: 429, headers: { 'Retry-After': '999999' },
    }));
    await deliverNextFloorNpLead(db, config, async (_url, init) => {
        assert.ok(init.headers['X-Anvatrix-Signature'].startsWith('sha256='));
        assert.equal('name' in JSON.parse(init.body), false);
        return completed('created');
    });
    assert.deepEqual(db.results.map(r => r.slice(2)), [
        [false, 'crm_http_503', 3600], [false, 'crm_http_429', 21600], [true, null, null],
    ]);
});
