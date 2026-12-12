import assert from 'node:assert/strict';
import { test } from 'node:test';
import axios from 'axios';
import { Capacitor } from '@capacitor/core';
import { api } from '../src/api/client.js';
import { crmApi } from '../src/api/crm.js';
import { queryClient } from '../src/api/queryClient.js';
import { DAILY_LOGIN_KEY, businessDay } from '../src/utils/dailySession.js';

test('Android requests enforce the sign-in day at dispatch and at receipt', async (t) => {
    let platform = 'android';
    t.mock.method(Capacitor, 'getPlatform', () => platform);
    const storage = new Map();
    globalThis.localStorage = {
        getItem: (k) => storage.get(k) ?? null,
        removeItem: (k) => storage.delete(k),
    };
    globalThis.window = new EventTarget();
    let redirects = 0;
    window.location = { replace: () => { redirects++; } };
    t.after(() => { delete globalThis.localStorage; delete globalThis.window; });

    const signedIn = (token, day) => {
        storage.set('sunaar.token', token);
        storage.set(DAILY_LOGIN_KEY, day);
    };
    const sent = [];
    const adapter = async (config) => {
        sent.push(config.headers.get('Authorization'));
        return { status: 200, data: {}, config };
    };

    signedIn('fixture-yesterday', '2000-01-01');
    await assert.rejects(api.post('/crm/example', {}, { adapter }), axios.isCancel);
    assert.equal(sent.length, 0);
    assert.equal(redirects, 1);
    for (const url of ['/auth/login', '/auth/forgot-password', '/auth/verify-otp', '/auth/reset-password']) {
        await api.post(url, {}, { adapter });
    }
    assert.deepEqual(sent, [undefined, undefined, undefined, undefined]);
    await api.post('/auth/logout', null, { adapter, headers: { Authorization: 'Bearer already-captured' } });
    assert.equal(sent.at(-1), 'Bearer already-captured');

    // One request crosses midnight; another finishes after a new person's
    // login. Neither reply may reach the screen or clear the new account.
    const today = businessDay();
    signedIn('fixture-old', today);
    await assert.rejects(api.get('/example', { adapter: async (config) => {
        storage.set(DAILY_LOGIN_KEY, '2000-01-01');
        return { status: 200, data: {}, config };
    } }), axios.isCancel);
    assert.equal(redirects, 2);
    for (const status of [200, 401]) {
        signedIn('fixture-old', today);
        await assert.rejects(api.get('/example', { adapter: async (config) => {
            signedIn('fixture-new', today);
            if (status === 401) throw new axios.AxiosError('Unauthorized', null, config, null, { status });
            return { status, data: {}, config };
        } }), axios.isCancel);
        assert.equal(storage.get('sunaar.token'), 'fixture-new');
        assert.equal(redirects, 2);
    }
    await api.get('/example', { adapter });
    assert.equal(sent.at(-1), 'Bearer fixture-new');

    const reads = [
        ['crm', 'work-queue', 'today', 1], ['crm', 'work-queue', 'overdue', 1],
        ['crm', 'work-queue', 'occasion-reminders', 92, today, 1],
    ];
    const occasion = { branchId: 7, custId: 'test', celebrationDate: today };
    let switchBeforeResponse = true;
    const originalAdapter = api.defaults.adapter;
    t.after(() => { api.defaults.adapter = originalAdapter; });
    api.defaults.adapter = async config => {
        if (switchBeforeResponse) signedIn('fixture-new', today);
        throw new axios.AxiosError('Occasion unavailable', null, config, null, { status: 404 });
    };
    for (const key of reads) queryClient.setQueryData(key, { rows: [] });
    t.after(() => queryClient.clear());
    signedIn('fixture-old', today);
    await assert.rejects(crmApi.occasionWish(occasion), axios.isCancel);
    for (const key of reads) assert.equal(queryClient.getQueryState(key).isInvalidated, false);
    switchBeforeResponse = false;
    await assert.rejects(crmApi.occasionWish(occasion), error => error.response?.status === 404);
    for (const key of reads) assert.equal(queryClient.getQueryState(key).isInvalidated, true);

    platform = 'web';
    signedIn('fixture-web', '2000-01-01');
    await api.get('/example', { adapter });
    assert.equal(sent.at(-1), 'Bearer fixture-web');
    assert.equal(redirects, 2);
});
