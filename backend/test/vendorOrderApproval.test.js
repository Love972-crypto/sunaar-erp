/* Showroom -> approval -> vendor.
 *
 * The three things worth a test here are the ones that fail SILENTLY if they
 * regress: who lands in pending_approval, who may sign one off, and whether a
 * vendor can see an order nobody approved. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { capacityQueryFixture } from './helpers/normCapacityFixture.js';
import {
    sendOrderToVendor, approveOrder, rejectOrder, listOrders,
} from '../src/services/vendorOrder.service.js';

/* Minimal client stub: sendOrderToVendor / approveOrder / rejectOrder all run
   BEGIN -> SELECT ... FOR UPDATE -> UPDATE -> history -> COMMIT on a pooled
   client, then re-read through getOrder on the pool. */
const installStubs = ({ row, onUpdate = () => {}, updateRowCount = 1 }) => {
    const calls = [];
    const handle = async (sql, params = []) => {
        calls.push({ sql, params });
        const capacity = capacityQueryFixture(sql, params);
        if (capacity) return capacity;
        if (/SELECT product_id, quantity,/.test(sql)) return { rows: [{
            product_id: 1, quantity: 1, name: 'BANGLE', master_category: 'gold-plain', net_weight: 2,
        }], rowCount: 1 };
        if (/FOR UPDATE/i.test(sql))                 return { rows: [row], rowCount: 1 };
        if (/^\s*UPDATE vendors\.orders/i.test(sql)) { onUpdate(sql, params); return { rows: [{ id: row.id }], rowCount: updateRowCount }; }
        if (/order_status_history/i.test(sql))       return { rows: [], rowCount: 1 };
        /* getOrder's re-read after COMMIT */
        if (/FROM vendors\.orders o/i.test(sql))     return { rows: [{ ...row, vendor_name: 'V' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    pool.connect = async () => ({ query: handle, release() {} });
    pool.query = handle;
    return calls;
};

const withStubs = async (fn) => {
    const q = pool.query;
    const c = pool.connect;
    try { return await fn(); } finally { pool.query = q; pool.connect = c; }
};

const draft = { id: 7, vendor_id: 3, order_no: 'VO-1', status: 'draft_cart', branch_id: 25, order_type: 'catalog' };
const pending = { ...draft, status: 'pending_approval', submitted_at: new Date().toISOString() };

test('a showroom role submits for approval; an approver sends straight out', async () => {
    for (const [role, expected] of [
        ['manager',        'pending_approval'],
        ['branch_manager', 'pending_approval'],
        ['floor_manager',  'pending_approval'],
        ['admin',          'sent_to_vendor'],
        ['super_admin',    'sent_to_vendor'],
        ['inventory',      'sent_to_vendor'],
    ]) {
        await withStubs(async () => {
            let nextStatus = null;
            installStubs({ row: draft, onUpdate: (sql, params) => { nextStatus = params[2]; } });
            await sendOrderToVendor(7, { actor: { role, sub: 1, branch_ids: [25] }, remarks: null });
            assert.equal(nextStatus, expected, `${role} should land in ${expected}`);
        });
    }
});

test('showroom roles cannot approve or reject — 403 before any SQL runs', async () => {
    for (const role of ['manager', 'branch_manager', 'floor_manager', 'user']) {
        await withStubs(async () => {
            const calls = installStubs({ row: pending });
            await assert.rejects(
                () => approveOrder(7, { actor: { role, sub: 1, branch_ids: [25] } }),
                (e) => e.status === 403,
            );
            await assert.rejects(
                () => rejectOrder(7, { reason: 'not needed', actor: { role, sub: 1, branch_ids: [25] } }),
                (e) => e.status === 403,
            );
            assert.equal(calls.length, 0, 'the guard must fire before the transaction opens');
        });
    }
});

test('rejection demands a real reason', async () => {
    await withStubs(async () => {
        installStubs({ row: pending });
        for (const reason of [undefined, '', '  ', 'no']) {
            await assert.rejects(
                () => rejectOrder(7, { reason, actor: { role: 'inventory', sub: 1, branch_ids: [25] } }),
                (e) => e.status === 400,
            );
        }
    });
});

test('approving anything that is not pending_approval is a 409, not a silent no-op', async () => {
    for (const status of ['draft_cart', 'sent_to_vendor', 'completed', 'rejected_by_approver']) {
        await withStubs(async () => {
            installStubs({ row: { ...draft, status } });
            await assert.rejects(
                () => approveOrder(7, { actor: { role: 'inventory', sub: 1, branch_ids: [25] } }),
                (e) => e.status === 409,
            );
        });
    }
});

test('a second approver racing the first gets 409 rather than a double send', async () => {
    await withStubs(async () => {
        /* Row still reads pending (their snapshot), but the guarded UPDATE
           matches nothing because the winner already moved it. */
        installStubs({ row: pending, updateRowCount: 0 });
        await assert.rejects(
            () => approveOrder(7, { actor: { role: 'inventory', sub: 1, branch_ids: [25] } }),
            (e) => e.status === 409,
        );
    });
});

test('a vendor never sees an order that was not actually sent', async () => {
    await withStubs(async () => {
        const calls = [];
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/COUNT\(\*\)::int AS total/i.test(sql)) return { rows: [{ total: 0 }], rowCount: 1 };
            return { rows: [], rowCount: 0 };
        };
        await listOrders({ vendorId: 3, vendorSafe: true, limit: 15, offset: 0 });
        assert.ok(
            calls.some(({ sql }) => /o\.sent_at IS NOT NULL/i.test(sql)),
            'vendorSafe listOrders must floor on sent_at',
        );

        calls.length = 0;
        /* Staff pass vendorId as an ordinary filter — they must keep seeing
           pre-send orders, so the floor must NOT key off vendorId. */
        await listOrders({ vendorId: 3, actor: { role: 'admin' }, limit: 15, offset: 0 });
        assert.ok(
            !calls.some(({ sql }) => /o\.sent_at IS NOT NULL/i.test(sql)),
            'a staff query filtered by vendor must not inherit the vendor floor',
        );
    });
});
