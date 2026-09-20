/* U269 (W11-02 follow-up 2) — PATCH /api/crm/celebrations forwards the call
   time, the customer's answer and the client retry key to the service, which
   validates all three (celebrations.service.js update). The service module is
   a module mock: nothing connects anywhere and nothing is written. The runner
   adds --experimental-test-module-mocks for this file. */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
let failWith = null;
mock.module(new URL('../src/services/celebrations.service.js', import.meta.url).href, { namedExports: {
    update: async (args) => {
        calls.push(args);
        if (failWith) throw failWith;
        return { call_status: args.call_status, history: { recorded: true, replayed: false } };
    },
    list: async () => ({}), filterOptions: async () => ({}), issues: async () => ({}), report: async () => ({}),
    correctDate: async () => ({}), savePhoto: async () => ({}), getPhoto: async () => null,
} });
const controller = await import('../src/controllers/celebrations.controller.js');

const reply = () => {
    const res = { statusCode: 200, body: null };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    res.set = () => res; res.setHeader = () => {}; res.send = (body) => { res.body = body; return res; };
    return res;
};
const quietly = async (work) => {
    const error = console.error; console.error = () => {};
    try { return await work(); } finally { console.error = error; }
};

test('update forwards attemptedAt, disposition and requestKey with the original fields and the session user', async () => {
    calls.length = 0;
    const user = { id: 7, role: 'user', branch_ids: [4] };
    const res = reply();
    await controller.update({ user, body: {
        branchId: 4, custId: 'C-100', celebrationDate: '2026-09-19', call_status: 'wished', celebrated: false,
        notes: 'Wished on the second call.', attemptedAt: '2026-09-19T04:30:00.000Z', disposition: 'satisfied',
        requestKey: 'celebration_attempt_0123456789abcdef',
    } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls, [{
        user, branchId: 4, custId: 'C-100', celebrationDate: '2026-09-19', call_status: 'wished', celebrated: false,
        notes: 'Wished on the second call.', attemptedAt: '2026-09-19T04:30:00.000Z', disposition: 'satisfied',
        requestKey: 'celebration_attempt_0123456789abcdef',
    }]);
});

test('a body without the new fields forwards them as undefined, and a body user never replaces the session', async () => {
    calls.length = 0;
    const user = { id: 8, role: 'manager', branch_ids: [4] };
    await controller.update({ user, body: {
        branchId: 4, custId: 'C-101', celebrationDate: '2026-09-19', call_status: 'no_answer', celebrated: false, notes: null,
        user: { id: 1, role: 'super_admin' }, extra: 'ignored',
    } }, reply());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].user, user, 'the session user, never the body');
    assert.equal(calls[0].attemptedAt, undefined);
    assert.equal(calls[0].disposition, undefined);
    assert.equal(calls[0].requestKey, undefined);
    assert.equal(Object.hasOwn(calls[0], 'extra'), false, 'only named fields are forwarded');
});

test("the service's validation errors reach the client with their status", async () => quietly(async () => {
    calls.length = 0;
    failWith = Object.assign(new Error('A call can be backdated by up to 24 hours.'), { status: 400, field: 'attemptedAt' });
    try {
        const res = reply();
        await controller.update({ user: { id: 9, role: 'user' }, body: {
            branchId: 4, custId: 'C-102', celebrationDate: '2026-09-19', call_status: 'no_answer',
            attemptedAt: '2026-09-10T04:30:00.000Z', requestKey: 'celebration_attempt_fedcba9876543210',
        } }, res);
        assert.equal(res.statusCode, 400);
        assert.match(JSON.stringify(res.body), /backdated by up to 24 hours/);
        assert.equal(calls[0].attemptedAt, '2026-09-10T04:30:00.000Z');
    } finally { failWith = null; }
}));
