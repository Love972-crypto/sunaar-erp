/* Guards for the Super Admin's Admins console.
 *
 * Two mistakes on this page are unrecoverable from inside the app: demoting
 * or disabling the last active Super Admin, and a Super Admin switching off
 * its own account. Both are refused server-side — the UI hides the controls
 * as a courtesy, but the service is what actually holds the line.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { listAdmins, updateAdmin, deleteAdmin } from '../src/services/user.service.js';

const SUPER = { id: 1, full_name: 'Owner', email: 'owner@example.com', role: 'super_admin', is_active: true };
const PLAIN = { id: 2, full_name: 'Desk',  email: 'desk@example.com',  role: 'admin',       is_active: true };

/* `target` is what findAdmin() returns; `otherSuperAdmins` is what the
   "would any active Super Admin be left?" count returns. */
const stubPool = ({ target, otherSuperAdmins = 0 }) => {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/COUNT\(\*\)::int AS n/i.test(sql))          return { rows: [{ n: otherSuperAdmins }], rowCount: 1 };
        if (/^\s*SELECT id, full_name, email, role, is_active\s+FROM admins/i.test(sql)) {
            return { rows: target ? [target] : [], rowCount: target ? 1 : 0 };
        }
        if (/^\s*DELETE FROM admins/i.test(sql))         return { rows: [], rowCount: 1 };
        if (/^\s*UPDATE admins/i.test(sql)) {
            return { rows: [{ ...target, ...params_to_row(params) }], rowCount: 1 };
        }
        if (/COUNT\(\*\) AS total/i.test(sql))           return { rows: [{ total: 0 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    return { calls, restore: () => { pool.query = original; } };
};

/* updateUser's admin UPDATE is ($1 name, $2 email, $3 role, $4 is_active, …). */
const params_to_row = ([full_name, email, role, is_active]) => ({ full_name, email, role, is_active });

const actorFor = (row) => ({ sub: row.id, account_type: 'admin', role: row.role });
const bodyFor  = (row, over = {}) => ({
    full_name: row.full_name, email: row.email, role: row.role, is_active: row.is_active, ...over,
});

const rejects = async (fn, pattern) => {
    await assert.rejects(fn, (err) => {
        assert.equal(err.status, 409, `expected a 409 conflict, got ${err.status}`);
        assert.match(err.message, pattern);
        return true;
    });
};

test('the last active Super Admin cannot be deleted', async () => {
    const { restore } = stubPool({ target: SUPER, otherSuperAdmins: 0 });
    try {
        await rejects(() => deleteAdmin(actorFor(PLAIN), SUPER.id), /last active Super Admin/i);
    } finally { restore(); }
});

test('a Super Admin can be deleted while another active one remains', async () => {
    const { restore } = stubPool({ target: SUPER, otherSuperAdmins: 1 });
    try {
        assert.equal(await deleteAdmin(actorFor(PLAIN), SUPER.id), true);
    } finally { restore(); }
});

test('an admin cannot delete its own account', async () => {
    const { restore } = stubPool({ target: SUPER, otherSuperAdmins: 5 });
    try {
        await rejects(() => deleteAdmin(actorFor(SUPER), SUPER.id), /delete your own account/i);
    } finally { restore(); }
});

test('the last active Super Admin cannot be demoted or switched off', async () => {
    for (const [label, over] of [
        ['demoted',      { role: 'admin' }],
        ['deactivated',  { is_active: false }],
    ]) {
        const { restore } = stubPool({ target: SUPER, otherSuperAdmins: 0 });
        try {
            await rejects(
                () => updateAdmin(actorFor(PLAIN), SUPER.id, bodyFor(SUPER, over)),
                /last active Super Admin/i,
            );
        } finally { restore(); }
        assert.ok(label);
    }
});

test('a Super Admin can be demoted once another active one exists', async () => {
    const { restore } = stubPool({ target: SUPER, otherSuperAdmins: 2 });
    try {
        const row = await updateAdmin(actorFor(PLAIN), SUPER.id, bodyFor(SUPER, { role: 'admin' }));
        assert.equal(row.role, 'admin');
    } finally { restore(); }
});

test('an admin cannot deactivate itself or change its own role', async () => {
    for (const [over, pattern] of [
        [{ is_active: false },  /deactivate your own account/i],
        [{ role: 'admin' },     /change your own role/i],
    ]) {
        const { restore } = stubPool({ target: SUPER, otherSuperAdmins: 5 });
        try {
            await rejects(() => updateAdmin(actorFor(SUPER), SUPER.id, bodyFor(SUPER, over)), pattern);
        } finally { restore(); }
    }
});

test('an admin may still edit its own name, email and password', async () => {
    const { restore } = stubPool({ target: SUPER, otherSuperAdmins: 0 });
    try {
        const row = await updateAdmin(actorFor(SUPER), SUPER.id, bodyFor(SUPER, {
            full_name: 'Owner Renamed',
            password: 'NewPass123',
        }));
        assert.equal(row.full_name, 'Owner Renamed');
    } finally { restore(); }
});

test('updating a missing admin reports not-found rather than throwing', async () => {
    const { restore } = stubPool({ target: null });
    try {
        assert.equal(await updateAdmin(actorFor(PLAIN), 999, bodyFor(PLAIN)), null);
        assert.equal(await deleteAdmin(actorFor(PLAIN), 999), false);
    } finally { restore(); }
});

test('listAdmins never widens into the employees table', async () => {
    const { calls, restore } = stubPool({ target: null });
    try {
        await listAdmins({ limit: 15, offset: 0 });
    } finally { restore(); }

    assert.ok(calls.length > 0, 'expected the list query to run');
    for (const { sql } of calls) {
        assert.doesNotMatch(sql, /FROM employees/i,
            'the admins register must not union in employee rows');
    }
    assert.ok(calls.some(({ sql }) => /FROM admins/i.test(sql)), 'expected an admins query');
});

test('an employee-only role filter still returns admins, not employees', async () => {
    const { calls, restore } = stubPool({ target: null });
    try {
        /* A crafted ?role=user must not turn this endpoint into a user list. */
        await listAdmins({ role: 'user', limit: 15, offset: 0 });
    } finally { restore(); }

    for (const { sql } of calls) {
        assert.doesNotMatch(sql, /FROM employees/i);
    }
});
