import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import * as service from '../src/services/customerReference.service.js';
import * as controller from '../src/controllers/customerReference.controller.js';

const manager = { role: 'branch_manager', branch_ids: [7] };
const rso = { role: 'user', branch_ids: [7], emp_code: 'E42' };
const referrals = [
    { branch_id: 7, mobile: '9012345678', ref_date: '2026-09-01', rso_emp_code: 42,
        rso_name: 'Own RSO', showroom_code: 'OWN', referred_name: 'Own Customer' },
    { branch_id: 7, mobile: '9023456789', ref_date: '2026-09-02', rso_emp_code: 43,
        rso_name: 'Other RSO', showroom_code: 'OWN', referred_name: 'Other Customer' },
    { branch_id: 8, mobile: '9034567891', ref_date: '2026-09-03', rso_emp_code: 44,
        rso_name: 'Outside RSO', showroom_code: 'OTHER', referred_name: 'Outside Customer' },
];
const details = ({ branch_id, mobile, ...row }) => row;
const response = () => ({ statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } });
const input = (mobile) => ({ user: rso, showroom: 'OWN', date: '2026-09-13',
    empCode: '42', empName: 'Own RSO', referrer: 'Example Referrer',
    referredName: 'Example Customer', mobile });

async function withDatabase(run, { failDetails = false } = {}) {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/SELECT id FROM core\.branches/.test(sql)) {
            return { rows: params[0] === 'OWN' ? [{ id: 7 }] : [{ id: 8 }] };
        }
        if (/ingest_referral_bulk\(/.test(sql)) {
            // The DB function reports a closed showroom's row as skipped (U170).
            const rows = JSON.parse(params[0]);
            const errors = rows.flatMap((row, i) => (row.showroom === 'CLOSED'
                ? [{ idx: i + 1, error: 'inactive_showroom', existing: null }] : []));
            return { rows: [{ result: { inserted: rows.length - errors.length, updated: 0, skipped: errors.length, errors } }] };
        }
        if (/ingest_referral\(/.test(sql)) {
            // A deactivated showroom is refused by the DB function before any insert (U170).
            if (params[0] === 'CLOSED') {
                return { rows: [{ receipt: { ok: false, error: 'inactive_showroom', value: 'CLOSED' } }] };
            }
            const found = referrals.find((row) => row.mobile === params[6]);
            return { rows: [{ receipt: found ? {
                ok: false, error: 'duplicate_mobile', value: found.mobile,
                existing: { ref_date: found.ref_date, rso_emp_code: found.rso_emp_code,
                    rso_name: found.rso_name, showroom: found.showroom_code },
                private_debug: 'global receipt data must not escape',
            } : { ok: true, action: 'inserted', id: 101, branch_id: 7, rso_emp_code: 42 } }] };
        }
        if (/SELECT EXISTS/.test(sql)) {
            // Global eligibility deliberately reveals only a boolean.
            assert.doesNotMatch(sql, /rso_name|referred_name|ref_date|JOIN/);
            return { rows: [{ exists: referrals.some((row) => row.mobile === params[0]) }] };
        }
        if (/SELECT r\.ref_date/.test(sql)) {
            if (failDetails) throw new Error('isolated database failure');
            let rows = referrals.filter((row) => row.mobile === params[0]);
            if (/AND 1=0/.test(sql)) rows = [];
            if (/r\.branch_id = ANY\(\$2::int\[\]\)/.test(sql)) {
                rows = rows.filter((row) => params[1].includes(row.branch_id));
            }
            if (/r\.rso_emp_code = \$2/.test(sql)) {
                rows = rows.filter((row) => row.rso_emp_code === params[1]);
            }
            return { rows: rows.slice(0, 1).map(details) };
        }
        throw new Error(`Unexpected fixture query: ${sql}`);
    };
    try { return await run(calls); }
    finally { pool.query = original; }
}

test('managers retain details within their branches, while global duplicate status never exposes another branch', async () => {
    await withDatabase(async (calls) => {
        assert.deepEqual(await service.checkMobile({ user: manager, mobile: referrals[1].mobile }),
            { exists: true, existing: details(referrals[1]) });
        assert.deepEqual(await service.checkMobile({ user: manager, mobile: referrals[2].mobile }),
            { exists: true });
        assert.match(calls[3].sql, /AND r\.branch_id = ANY\(\$2::int\[\]\)/);
        assert.deepEqual(calls[3].params, [referrals[2].mobile, [7]]);
    });
});

test('RSOs see only their own reference details, including when another RSO shares their branch', async () => {
    await withDatabase(async (calls) => {
        assert.deepEqual(await service.checkMobile({ user: rso, mobile: referrals[0].mobile }),
            { exists: true, existing: details(referrals[0]) });
        assert.deepEqual(await service.checkMobile({ user: rso, mobile: referrals[1].mobile }),
            { exists: true });
        assert.deepEqual(await service.checkMobile({ user: rso, mobile: referrals[2].mobile }),
            { exists: true });
        assert.match(calls[3].sql, /AND r\.rso_emp_code = \$2/);
        assert.deepEqual(calls[3].params, [referrals[1].mobile, 42]);
    });
});

test('administrators retain network-wide details and every manager role follows the same branch policy', async () => {
    await withDatabase(async () => {
        for (const role of ['super_admin', 'admin']) {
            assert.deepEqual(await service.checkMobile({ user: { role }, mobile: referrals[2].mobile }),
                { exists: true, existing: details(referrals[2]) });
        }
        for (const role of ['branch_manager', 'manager', 'floor_manager']) {
            assert.deepEqual(await service.checkMobile({ user: { ...manager, role }, mobile: referrals[2].mobile }),
                { exists: true });
        }
    });
});

test('missing branch or RSO identifiers expose no details', async () => {
    await withDatabase(async (calls) => {
        for (const user of [{ role: 'manager', branch_ids: [] }, { role: 'user', emp_code: null }]) {
            assert.deepEqual(await service.checkMobile({ user, mobile: referrals[0].mobile }), { exists: true });
        }
        assert.ok(calls.filter(({ sql }) => /SELECT r\.ref_date/.test(sql)).every(({ sql }) => /AND 1=0/.test(sql)));
    });
});

test('missing and unsupported principals cannot use lookup, creation or form options', async () => {
    await withDatabase(async (calls) => {
        for (const user of [undefined, { role: 'vendor', emp_code: '42' }]) {
            await assert.rejects(service.checkMobile({ user, mobile: referrals[0].mobile }), { status: 403 });
            await assert.rejects(service.createReferral({ ...input(referrals[0].mobile), user }), { status: 403 });
            await assert.rejects(service.formOptions({ user }), { status: 403 });
        }
        assert.equal(calls.length, 0);
    });
});

test('lookup controller forwards the authenticated principal before returning any details', async () => {
    await withDatabase(async () => {
        const res = response();
        await controller.checkMobile({ user: manager, query: { mobile: referrals[2].mobile } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body, { exists: true });
    });
});

test('duplicate creation strips global receipt details for another branch or another RSO', async () => {
    await withDatabase(async () => {
        for (const [user, mobile] of [[manager, referrals[2].mobile], [rso, referrals[1].mobile]]) {
            const res = response();
            await controller.createReferral({ user, body: input(mobile) }, res);
            assert.equal(res.statusCode, 400);
            assert.deepEqual(res.body, { ok: false, error: 'duplicate_mobile', value: mobile,
                message: 'This mobile is already a reference.' });
        }
    });
});

test('authorized duplicate creation retains display details through a fresh scoped lookup', async () => {
    await withDatabase(async () => {
        const receipt = await service.createReferral(input(referrals[0].mobile));
        assert.deepEqual(receipt, { ok: false, error: 'duplicate_mobile', value: referrals[0].mobile,
            existing: { ref_date: '2026-09-01', rso_emp_code: 42, rso_name: 'Own RSO', showroom: 'OWN' } });
    });
});

test('successful creation keeps its receipt and branch/RSO submission guards still reject unauthorized input', async () => {
    await withDatabase(async (calls) => {
        assert.deepEqual(await service.createReferral(input('9045678912')),
            { ok: true, action: 'inserted', id: 101, branch_id: 7, rso_emp_code: 42 });
        await assert.rejects(service.createReferral({ ...input('9045678912'), showroom: 'OTHER' }), { status: 403 });
        await assert.rejects(service.createReferral({ ...input('9045678912'), empCode: '43' }), { status: 403 });
        assert.equal(calls.filter(({ sql }) => /ingest_referral\(/.test(sql)).length, 1);
    });
});

test('authorization query failures never fall back to the raw global duplicate receipt', async () => {
    await withDatabase(async () => {
        await assert.rejects(service.checkMobile({ user: manager, mobile: referrals[2].mobile }), /isolated database failure/);
        await assert.rejects(service.createReferral(input(referrals[1].mobile)), /isolated database failure/);
    }, { failDetails: true });
});

test('mobile normalization and absent-number eligibility stay compatible without a details query', async () => {
    await withDatabase(async (calls) => {
        assert.deepEqual(await service.checkMobile({ user: rso, mobile: '90123 45678' }),
            { exists: true, existing: details(referrals[0]) });
        assert.deepEqual(await service.checkMobile({ user: rso, mobile: '9045678912' }), { exists: false });
        assert.deepEqual(await service.checkMobile({ user: rso, mobile: '123' }), { exists: false });
        assert.equal(calls.length, 3);
    });
});

test('a closed (deactivated) showroom is refused with a clear message, for the admin create path the service does not pre-check', async () => {
    await withDatabase(async (calls) => {
        const res = response();
        await controller.createReferral({
            user: { role: 'admin' },
            body: { ...input('9045678912'), showroom: 'CLOSED' },
        }, res);
        assert.equal(res.statusCode, 400);
        assert.deepEqual(res.body, {
            ok: false, error: 'inactive_showroom', value: 'CLOSED',
            message: 'This showroom is closed. References can only be added for active showrooms.',
        });
        assert.equal(calls.filter(({ sql }) => /ingest_referral\(/.test(sql)).length, 1,
            'admins reach the DB function, which enforces the active-showroom rule');
    });
});

test('the bulk import names a closed showroom as the reason a row was skipped', async () => {
    await withDatabase(async () => {
        const result = await service.bulkImport({ rows: [
            { showroom_code: 'OWN', date: '2026-09-13', emp_id: '42', emp_name: 'Own RSO',
                who_gave_the_reference: 'Example Referrer', referred_customer_name: 'Open Showroom Customer',
                referred_customer_mobile: '9045678912' },
            { showroom_code: 'CLOSED', date: '2026-09-13', emp_id: '42', emp_name: 'Own RSO',
                who_gave_the_reference: 'Example Referrer', referred_customer_name: 'Closed Showroom Customer',
                referred_customer_mobile: '9056789123' },
        ] });
        assert.deepEqual(result, {
            inserted: 1, updated: 0, skipped: 1,
            errors: [{ row: 3, message: 'Showroom is closed (deactivated)' }],
        });
    });
});
