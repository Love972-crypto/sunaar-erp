/* SH-01 (RESTORE_LIST, owner 25-Sep-2026): the shell names who is signed in
 * again - showroom PCs are shared by many staff. The old sidebar footer showed
 * the full name, and the old top-bar chip the role label only when the account
 * had one. shellIdentity is what AppShell shows beside Sign out (and, on a
 * phone, at the top of the More sheet).
 *   node --test web/test/shell-identity.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { employeeShowroom, shellIdentity } from '../src/utils/shellIdentity.js';

test('name and role label, joined the way the access-denied page joins them', () => {
    assert.deepEqual(shellIdentity({ full_name: 'Synthetic Admin', role_display: 'Super Admin', role: 'super_admin' }),
        { name: 'Synthetic Admin', role: 'Super Admin', label: 'Synthetic Admin · Super Admin' });
});

test('no role label means no role: nothing is made up from the raw role string', () => {
    assert.deepEqual(shellIdentity({ full_name: 'Synthetic Greeter', role: 'greeter' }),
        { name: 'Synthetic Greeter', role: '', label: 'Synthetic Greeter' });
    assert.deepEqual(shellIdentity({ full_name: ' Synthetic RSO ', role_display: '   ', role: 'user' }),
        { name: 'Synthetic RSO', role: '', label: 'Synthetic RSO' });
});

test('a role label without a name still says which kind of account is signed in', () => {
    assert.deepEqual(shellIdentity({ full_name: null, role_display: 'Vendor' }), { name: '', role: 'Vendor', label: 'Vendor' });
});

test('nothing to show is null, never an empty chip or a placeholder', () => {
    assert.equal(shellIdentity(null), null);
    assert.equal(shellIdentity(undefined), null);
    assert.equal(shellIdentity({ full_name: '', role_display: '' }), null);
    assert.equal(shellIdentity({ full_name: 42, role_display: { x: 1 } }), null);
});

test('primary showroom uses the signed-in employee assignment and keeps other account types separate', () => {
    const employee = { account_type: 'employee', branch_name: ' Test showroom ', branch_code: 'TST', branch_ids: [7, 8] };
    assert.equal(employeeShowroom(employee), 'Test showroom');
    assert.equal(employeeShowroom({ ...employee, branch_name: null }), 'TST');
    assert.equal(employeeShowroom({ ...employee, branch_name: '', branch_code: '' }), '');
    assert.equal(employeeShowroom({ ...employee, account_type: 'vendor' }), '');
});
